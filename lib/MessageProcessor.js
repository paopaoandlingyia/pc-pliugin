import sharp from 'sharp';

export class MessageProcessor {
    constructor(redis, conversationManager, apiLogger) {
        this.redis = redis;
        this.conversationManager = conversationManager;
        this.apiLogger = apiLogger;
        this.botName = 'Bot';
    }

    setBotName(name) {
        this.botName = name;
    }

    async processMessage(e, processor) {
        let conversation = await this.conversationManager.getConversation(e);
        const newMessage = await this.createNewMessage(e);
        
        // 首先将用户消息保存到 Redis
        await this.conversationManager.appendMessage(e, newMessage);
        
        // 更新本地conversation数组
        conversation.push(newMessage);
        
        if (processor) {
            return await processor(conversation);
        }
        
        return conversation;
    }

    async createNewMessage(e) {
        const timestamp = this.getFormattedTimestamp();
        const quotedContent = await this.processQuotedMessage(e);
        const imageBase64 = await this.processImageFromMessage(e);
        const content = await this.processTextContent(e);
        
        return this.formatMessage(e, timestamp, quotedContent, content, imageBase64);
    }

    getFormattedTimestamp() {
        return new Date().toLocaleString('zh-CN', {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false
        });
    }

    async processQuotedMessage(e) {
        const replyMessage = e.message.find(msg => msg.type === 'reply');
        if (!replyMessage) return { text: '', images: [] };

        try {
            let reply;
            if (e.group) {
                reply = await e.group.getChatHistory(replyMessage.id, 1);
            } else if (e.friend) {
                reply = await e.friend.getChatHistory(replyMessage.id, 1);
            }

            if (reply && reply.length > 0) {
                const quotedMsg = reply[0].message;
                if (Array.isArray(quotedMsg)) {
                    const textContent = quotedMsg
                        .filter(msg => msg.type === 'text')
                        .map(msg => msg.text)
                        .join('');
                    
                    // 处理引用消息中的图片
                    const images = [];
                    for (const msg of quotedMsg.filter(msg => msg.type === 'image' || (msg.type === 'CQ:image' && msg.url))) {
                        try {
                            const response = await fetch(msg.url);
                            if (!response.ok) continue;
                            const buffer = await response.arrayBuffer();
                            const optimized = await this.optimizeImage(Buffer.from(buffer));
                            images.push({
                                base64: optimized.buffer.toString('base64'),
                                format: optimized.format
                            });
                        } catch (error) {
                            console.error('处理引用图片时出错:', error);
                        }
                    }
                    
                    return { text: textContent, images };
                }
            }
        } catch (error) {
            console.error('获取引用消息失败:', error);
        }
        return { text: '', images: [] };
    }

    async optimizeImage(buffer) {
        try {
            // 获取图片元数据
            const metadata = await sharp(buffer).metadata();
            const format = metadata.format;
            
            // 根据原始格式决定处理方式
            let processedImage = sharp(buffer);
            
            // 对于 GIF，只处理第一帧避免动画丢失
            if (format === 'gif') {
                processedImage = sharp(buffer, { pages: 1 });
            }
            
            // 调整尺寸
            processedImage = processedImage.resize(1280, 1280, {
                fit: 'inside',
                withoutEnlargement: true
            });
            
            // 根据原格式选择输出格式
            let outputBuffer;
            let outputFormat;
            
            switch (format) {
                case 'png':
                    // 保留 PNG 格式以保持透明度
                    outputBuffer = await processedImage.png({
                        quality: 85,
                        compressionLevel: 6
                    }).toBuffer();
                    outputFormat = 'png';
                    break;
                    
                case 'gif':
                    // GIF 转为静态 PNG 或 JPEG
                    if (metadata.hasAlpha) {
                        outputBuffer = await processedImage.png({
                            quality: 85,
                            compressionLevel: 6
                        }).toBuffer();
                        outputFormat = 'png';
                    } else {
                        outputBuffer = await processedImage.jpeg({
                            quality: 85
                        }).toBuffer();
                        outputFormat = 'jpeg';
                    }
                    break;
                    
                case 'webp':
                    // 保留 WebP 格式
                    outputBuffer = await processedImage.webp({
                        quality: 85
                    }).toBuffer();
                    outputFormat = 'webp';
                    break;
                    
                default:
                    // 其他格式（包括 JPEG）转为 JPEG
                    outputBuffer = await processedImage.jpeg({
                        quality: 85
                    }).toBuffer();
                    outputFormat = 'jpeg';
            }
            
            return {
                buffer: outputBuffer,
                format: outputFormat
            };
        } catch (error) {
            console.error('图片优化失败，使用原始图片:', error);
            // 如果处理失败，返回原始图片
            return {
                buffer: buffer,
                format: 'jpeg' // 默认假设为 JPEG
            };
        }
    }

    async processImageFromMessage(e) {
        if (!e.message) return [];
        
        // 扩展图片检测
        const imgMsgs = e.message.filter(msg =>
            msg.type === 'image' ||
            (msg.type === 'CQ:image' && msg.url) ||
            (msg.url && msg.url.match(/\.(jpg|jpeg|png|gif|webp)$/i))
        );
        
        const images = [];
        for (const imgMsg of imgMsgs) {
            try {
                const response = await fetch(imgMsg.url);
                if (!response.ok) continue;
                const buffer = await response.arrayBuffer();
                const optimized = await this.optimizeImage(Buffer.from(buffer));
                images.push({
                    base64: optimized.buffer.toString('base64'),
                    format: optimized.format
                });
            } catch (error) {
                console.error('处理图片时出错:', error, '图片URL:', imgMsg.url);
            }
        }
        return images;
    }

    async processTextContent(e) {
        if (!e.message || !Array.isArray(e.message)) return '';

        const content = await Promise.all(e.message.map(async msg => {
            if (msg.type === 'text') {
                return msg.text;
            } else if (msg.type === 'at') {
                return await this.processAtMessage(e, msg);
            }
            return '';
        }));

        return content.join('').trim();
    }

    async processAtMessage(e, msg) {
        if (String(msg.qq) === String(e.self_id)) {
            return `@${this.botName}`;
        }
        
        let name = msg.qq;
        try {
            if (e.group) {
                const groupMembers = e.bot.gml.get(e.group_id);
                if (groupMembers) {
                    const member = groupMembers.get(Number(msg.qq));
                    if (member) {
                        name = member.card || member.nickname;
                    }
                }
            }
        } catch (err) {
            console.log('获取群成员昵称失败:', err);
        }
        return `@${name}`;
    }

    formatMessage(e, timestamp, quotedContent, content, imageBase64Array) {
        if (e.isGroup) {
            const nickname = e.sender.card || e.sender.nickname;
            const userId = e.sender.user_id;
            let formattedContent = `[${timestamp}]昵称为“${nickname}”QQ号为“${userId}”的群友说：`;
            
            if (quotedContent.text) {
                formattedContent += `\n> ${quotedContent.text}\n`;
            }
            
            formattedContent += content || '';
            
            const allContent = [{
                type: 'text',
                text: formattedContent
            }];

            // 添加引用的图片
            if (quotedContent.images && quotedContent.images.length > 0) {
                quotedContent.images.forEach(image => {
                    allContent.push({
                        type: 'image_url',
                        image_url: {
                            url: `data:image/${image.format};base64,${image.base64}`
                        }
                    });
                });
            }

            // 添加当前消息的图片
            if (imageBase64Array && imageBase64Array.length > 0) {
                imageBase64Array.forEach(image => {
                    allContent.push({
                        type: 'image_url',
                        image_url: {
                            url: `data:image/${image.format};base64,${image.base64}`
                        }
                    });
                });
            }

            return {
                role: 'user',
                content: allContent.length === 1 ? formattedContent : allContent
            };
        } else {
            const allContent = [];
            if (content) {
                allContent.push({
                    type: 'text',
                    text: content
                });
            }

            if (imageBase64Array && imageBase64Array.length > 0) {
                imageBase64Array.forEach(image => {
                    allContent.push({
                        type: 'image_url',
                        image_url: {
                            url: `data:image/${image.format};base64,${image.base64}`
                        }
                    });
                });
            }

            return {
                role: 'user',
                content: allContent.length === 1 && !imageBase64Array ? content : allContent
            };
        }
    }

    async prepareMessagesForAPI(messages) {
        const processedMessages = [];
        
        for (const msg of messages) {
            if (Array.isArray(msg.content)) {
                const processedContent = await Promise.all(msg.content.map(async item => {
                    if (item.type === 'image_buffer' && item.buffer) {
                        // 确保是 Buffer 对象
                        const buffer = Buffer.isBuffer(item.buffer) ?
                            item.buffer : Buffer.from(item.buffer);
                        
                        // 优化图片并获取格式
                        const optimized = await this.optimizeImage(buffer);
                        
                        return {
                            type: 'image_url',
                            image_url: {
                                url: `data:image/${optimized.format};base64,${optimized.buffer.toString('base64')}`
                            }
                        };
                    }
                    return item;
                }));
                
                processedMessages.push({
                    ...msg,
                    content: processedContent
                });
            } else {
                processedMessages.push(msg);
            }
        }
             
        return processedMessages;
    }
}