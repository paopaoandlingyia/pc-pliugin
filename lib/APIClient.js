export class APIClient {
    // 定义类常量
    static MAX_RETRIES = 3;
    static RETRY_DELAY = 1000;  // 1秒

    constructor(apiUrl, apiKey) {
        this.apiUrl = apiUrl;
        this.apiKey = apiKey;
    }

    async generateReply(params) {
        const requestBody = {
            model: params.model,
            messages: params.messages,
            stream: params.stream || false,
        };

        if (params.tools) {
            requestBody.tools = params.tools;
            requestBody.tool_choice = params.tool_choice || "auto";
        }

        // 如果是仅用于日志记录，直接返回请求体
        if (params.forLog) {
            return requestBody;
        }

        try {
            // 使用makeRequest方法代替直接fetch，初始重试计数为0
            return await this.makeRequest(requestBody, 0);
        } catch (error) {
            console.error('API Request failed:', error);
            throw error; // 重新抛出错误，以便调用者可以处理
        }
    }


    async makeRequest(requestBody, retryCount) {
        try {
            const response = await fetch(this.apiUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${this.apiKey}`
                },
                body: JSON.stringify(requestBody)
            });

            if (!response.ok) {
                let errorBody = null;
                try {
                    errorBody = await response.text();
                } catch (e) {
                    // Ignore errors reading the response body
                }
                const error = new Error(`HTTP error: ${response.status} ${response.statusText}. Response body: ${errorBody}`);
                error.status = response.status;
                error.body = errorBody;
                throw error;
            }

            if (requestBody.stream) {
                const reader = response.body.getReader();
                const decoder = new TextDecoder('utf-8');
                let buffer = '';
                const choices = [{ message: { role: 'assistant', content: '' } }];

                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;

                    buffer += decoder.decode(value, { stream: true });
                    const lines = buffer.split('\n');
                    buffer = lines.pop();

                    for (const line of lines) {
                        if (line.startsWith('data: ')) {
                            const data = line.substring(6);
                            if (data.trim() === '[DONE]') {
                                break;
                            }
                            try {
                                const chunk = JSON.parse(data);
                                if (chunk.choices && chunk.choices[0].delta && chunk.choices[0].delta.content) {
                                    choices[0].message.content += chunk.choices[0].delta.content;
                                }
                            } catch (e) {
                                console.error('Error parsing stream chunk:', e, `Raw data: "${data}"`);
                            }
                        }
                    }
                }
                return { choices };
            } else {
                return await response.json();
            }

        } catch (error) {
            if (retryCount < APIClient.MAX_RETRIES) {
                const delay = APIClient.RETRY_DELAY * Math.pow(2, retryCount);
                console.log(`Request failed, retrying in ${delay}ms (attempt ${retryCount + 1}): ${error.message}`);
                await new Promise(resolve => setTimeout(resolve, delay));
                return this.makeRequest(requestBody, retryCount + 1);
            }
            console.error(`API request failed after ${APIClient.MAX_RETRIES} retries:`, error);
            throw error;
        }
    }
}
