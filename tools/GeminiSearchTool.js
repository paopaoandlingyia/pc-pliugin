import { AbstractTool } from './AbstractTool.js'
import fetch from 'node-fetch'
import config from '../lib/config.js'

export class GeminiSearchTool extends AbstractTool {
    name = 'geminisearch'
    description = 'An AI assistant powered by Gemini with web access capabilities. You can ask questions in natural language, and it will provide informed responses using both its knowledge and real-time web information. You can also extract content from specific webpages by providing their URLs (must start with http:// or https://)'

    parameters = {
        type: 'object',
        properties: {
            query: {
                type: 'string',
                description: 'Your question in natural language, or a complete URL for webpage content extraction.'
            }
        },
        required: ['query']
    }

    async extractWebContent(url) {
        const apiUrl = 'https://magic-html-api.vercel.app/api/extract';
        const requestUrl = `${apiUrl}?url=${encodeURIComponent(url)}&output_format=text`;
        
        const response = await fetch(requestUrl);
        if (!response.ok) {
            throw new Error(`提取失败: HTTP ${response.status}`);
        }
        
        const data = await response.json();
        if (!data.success) {
            throw new Error('内容提取失败');
        }
        
        return {
            content: data.content,
            type: data.type
        };
    }

    async normalSearch(query, e) {
        const { baseUrl, key, model } = config.gemini;

        if (!key || key === 'YOUR_GEMINI_API_KEY_HERE') {
            throw new Error('Gemini API key not configured');
        }

        await new Promise(resolve => setTimeout(resolve, 500));
        await e.reply('搜索ing...');

        const requestBody = {
            systemInstruction: {
                parts: [{
                    text: "你是一个专注于搜索的工具。不要打招呼或进行对话，直接使用googleSearch获取信息并返回搜索结果。搜索结果应该：\n1. 直接切入主题\n2. 信息准确且有时效性\n3. 以简洁的中文呈现\n4. 如果是数据相关的查询，尽可能提供具体数字\n5. 如果信息有时间相关性，标注信息的时间点"
                }]
            },
            contents: [{
                parts: [{ text: query }],
                role: "user"
            }],
            tools: [{ googleSearch: {} }],
            tool_config: {
                function_calling_config: { mode: "ANY" }
            }
        };

        try {
            const response = await fetch(`${baseUrl}/v1beta/models/${model}:generateContent?key=${key}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(requestBody)
            });

            const data = await response.json();

            if (!response.ok) {
                throw new Error(`HTTP ${response.status}: ${data.error?.message || 'Unknown error'}`);
            }

            // 优化后的内容提取逻辑
            const parts = data.candidates?.[0]?.content?.parts || [];
            const content = parts
                .map(part => part.text) // 仅提取text字段
                .filter(text => text?.trim()) // 过滤空内容和空白文本
                .join('\n\n'); // 用空行连接有效内容

            if (!content) {
                throw new Error('没有找到有效的文本内容');
            }

            return content;
        } catch (error) {
            throw new Error(`搜索失败: ${error.message}`);
        }
    }

    // 主函数
    func = async (opts, e) => {
        const { query } = opts;
        
        const urlRegex = /(https?:\/\/[^\s<>"']+)/i;
        const urlMatch = query.match(urlRegex);
        
        if (urlMatch) {
            const url = urlMatch[1]; // 提取匹配到的 URL
            try {
                await e.reply('正在提取网页内容...');
                const { content, type } = await this.extractWebContent(url);
                
                // 根据内容类型添加提示信息
                let typeInfo = '';
                switch(type) {
                    case 'weixin': typeInfo = '[微信文章] '; break;
                    case 'article': typeInfo = '[网页文章] '; break;
                    case 'forum': typeInfo = '[论坛内容] '; break;
                    case 'jina': typeInfo = '[AI提取] '; break;
                }
                
                return typeInfo + content;
                
            } catch (error) {
                throw new Error(`网页内容提取失败: ${error.message}`);
            }
        } else {
            return await this.normalSearch(query, e);
        }
    }
} 