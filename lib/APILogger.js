import fs from 'fs';
import path from 'path';

export class APILogger {
    constructor(logDir) {
        this.logDir = logDir;
        
        if (!fs.existsSync(this.logDir)) {
            fs.mkdirSync(this.logDir, { recursive: true });
        }
    }

    getLogId(context) {
        return context.isGroup ? `group_${context.group_id}` : `private_${context.sender.user_id}`;
    }

    log(context, type, data) {
        const logId = this.getLogId(context);
        const logFile = path.join(this.logDir, `${logId}.txt`);
        
        let logData = JSON.parse(JSON.stringify(data));
        
        if (logData.messages || logData.request_body?.messages) {
            const messages = logData.messages || logData.request_body?.messages;
            if (messages) {
                const processedMessages = messages.map(msg => {
                    if (Array.isArray(msg.content)) {
                        return {
                            ...msg,
                            content: msg.content.map(item => {
                                if (item.type === 'image_url' && item.image_url?.url) {
                                    // 检查URL是否是base64编码
                                    const isBase64 = item.image_url.url.startsWith('data:image');
                                    return {
                                        type: 'image_url',
                                        // 如果是base64则替换为'[图片]', 否则保持原样
                                        image_url: { url: isBase64 ? '[图片]' : item.image_url.url }
                                    };
                                }
                                return item;
                            })
                        };
                    }
                    return msg;
                });

                if (logData.messages) {
                    logData.messages = processedMessages;
                } else if (logData.request_body) {
                    logData.request_body.messages = processedMessages;
                }
            }
        }
        
        const logEntry = {
            timestamp: new Date().toISOString(),
            type,
            data: logData
        };

        fs.appendFileSync(
            logFile,
            JSON.stringify(logEntry, null, 2) + '\n------------------------------------\n',
            'utf8'
        );
    }

    clearLog(context) {
        const logId = this.getLogId(context);
        const logFile = path.join(this.logDir, `${logId}.txt`);
        
        try {
            if (fs.existsSync(logFile)) {
                fs.unlinkSync(logFile);
            }
        } catch (error) {
            console.error(`清除日志文件失败: ${logFile}`, error);
        }
    }
} 