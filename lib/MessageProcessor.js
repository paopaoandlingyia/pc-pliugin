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
        
        await this.conversationManager.appendMessage(e, newMessage);
        
        conversation.push(newMessage);
        
        if (processor) {
            return await processor(conversation);
        }
        
        return conversation;
    }

    async createNewMessage(e) {
        const timestamp = this.getFormattedTimestamp();
        const quotedContent = await this.processQuotedMessage(e);
        const imageData = await this.processImageFromMessage(e);
        const content = await this.processTextContent(e);
        
        return this.formatMessage(e, timestamp, quotedContent, content, imageData);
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
                    
                    const images = [];
                    for (const msg of quotedMsg.filter(msg => msg.type === 'image' || (msg.type === 'CQ:image' && msg.url))) {
                        let format = 'unknown';
                        try {
                            const response = await fetch(msg.url, {
                                method: 'GET',
                                headers: { 'Range': 'bytes=0-511' }
                            });
                            
                            if (response.ok || response.status === 206) {
                                const contentType = response.headers.get('content-type');
                                if (contentType && contentType.startsWith('image/')) {
                                    format = contentType.split('/')[1].split('+')[0].toLowerCase();
                                }
                            }
                        } catch (fetchError) {
                             console.error(`获取图片Content-Type失败: ${msg.url}`, fetchError);
                        }

                        if (format === 'unknown') {
                             const tryExt = (name) => {
                                if (!name) return null;
                                const m = String(name).toLowerCase().match(/\.(jpe?g|png|gif|webp)$/i);
                                return m ? (m[1] === 'jpg' ? 'jpeg' : m[1]) : null;
                            };
                            try {
                                let ext = tryExt(msg.file);
                                if (!ext) {
                                    const u = new URL(msg.url);
                                    ext = tryExt(u.pathname) || tryExt(u.searchParams.get('file'));
                                }
                                if(ext) format = ext;
                            } catch {}
                        }
                        
                        images.push({
                            url: msg.url,
                            format: format,
                            message_id: reply[0].message_id
                        });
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
            let processedImage = sharp(buffer);

            const metadata = await sharp(buffer).metadata();
            if (metadata.pages && metadata.pages > 1) {
                processedImage = sharp(buffer, { pages: 1 });
            }

            processedImage = processedImage.resize(1280, 1280, {
                fit: 'inside',
                withoutEnlargement: true
            });

            const outputBuffer = await processedImage.webp({ quality: 85 }).toBuffer();
            return { buffer: outputBuffer, format: 'webp' };
        } catch (error) {
            console.error('图片优化/转换失败:', error);
            return null;
        }
    }

    async processImageFromMessage(e) {
        if (!e.message) return [];
        
        const imgMsgs = e.message.filter(msg =>
            msg.type === 'image' ||
            (msg.type === 'CQ:image' && msg.url) ||
            (msg.url && msg.url.match(/\.(jpg|jpeg|png|gif|webp)$/i))
        );
        
        const images = [];
        for (const imgMsg of imgMsgs) {
            let format = 'unknown';
            try {
                const response = await fetch(imgMsg.url, {
                    method: 'GET',
                    headers: { 'Range': 'bytes=0-511' }
                });

                if (response.ok || response.status === 206) {
                    const contentType = response.headers.get('content-type');
                    if (contentType && contentType.startsWith('image/')) {
                        format = contentType.split('/')[1].split('+')[0].toLowerCase();
                    }
                }
            } catch (fetchError) {
                console.error(`获取图片Content-Type失败: ${imgMsg.url}`, fetchError);
            }

            if (format === 'unknown') {
                const tryExt = (name) => {
                    if (!name) return null;
                    const m = String(name).toLowerCase().match(/\.(jpe?g|png|gif|webp)$/i);
                    return m ? (m[1] === 'jpg' ? 'jpeg' : m[1]) : null;
                };
                try {
                    let ext = tryExt(imgMsg.file);
                    if (!ext) {
                        const u = new URL(imgMsg.url);
                        ext = tryExt(u.pathname) || tryExt(u.searchParams.get('file'));
                    }
                    if(ext) format = ext;
                } catch {}
            }
            
            images.push({
                url: imgMsg.url,
                format: format,
                message_id: e.message_id
            });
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

    formatMessage(e, timestamp, quotedContent, content, imageArray) {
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

            const addImages = (images) => {
                if (images && images.length > 0) {
                    images.forEach(image => {
                        allContent.push({
                            type: 'image',
                            url: image.url,
                            format: image.format,
                            message_id: image.message_id
                        });
                    });
                }
            };

            addImages(quotedContent.images);
            addImages(imageArray);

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

            if (imageArray && imageArray.length > 0) {
                imageArray.forEach(image => {
                    allContent.push({
                        type: 'image',
                        url: image.url,
                        format: image.format,
                        message_id: image.message_id
                    });
                });
            }

            return {
                role: 'user',
                content: allContent.length === 1 && (!imageArray || imageArray.length === 0) ? content : allContent
            };
        }
    }

    async #refreshImageUrl(item, e) {
        if (!item.url.includes('multimedia.nt.qq.com.cn') || !item.message_id) {
            return item.url;
        }

        try {
            console.log(`[+] 刷新QQ图片URL, message_id: ${item.message_id}`);
            let history;
            const source = e.group || e.friend;
            if (source) {
                history = await source.getChatHistory(item.message_id, 1);
            }

            if (history && history.length > 0) {
                const refreshedMsg = history[0];
                let imageInRefreshed;

                try {
                    const originalUrl = new URL(item.url);
                    const fileId = originalUrl.searchParams.get('fileid');

                    if (fileId) {
                        imageInRefreshed = refreshedMsg.message.find(m => {
                            if ((m.type === 'image' || m.type === 'CQ:image') && m.url) {
                                try {
                                    const newUrl = new URL(m.url);
                                    return newUrl.searchParams.get('fileid') === fileId;
                                } catch { return false; }
                            }
                            return false;
                        });
                    }
                } catch (e) {
                    console.warn('[!] 解析原始图片URL失败, 将使用旧的查找逻辑', item.url);
                }

                if (!imageInRefreshed) {
                    imageInRefreshed = refreshedMsg.message.find(m => m.type === 'image' || m.type === 'CQ:image');
                }

                if (imageInRefreshed && imageInRefreshed.url) {
                    console.log(`[+] URL刷新成功: ${imageInRefreshed.url}`);
                    return imageInRefreshed.url;
                }
            }
        } catch (error) {
            console.error(`刷新图片URL失败, message_id: ${item.message_id}`, error);
        }
        
        console.warn(`[!] URL刷新失败，使用旧URL: ${item.url}`);
        return item.url;
    }

    async prepareMessagesForAPI(messages, e) {
        const processedMessages = [];
        const safeUrlFormats = ['jpeg', 'jpg', 'png', 'webp'];

        for (const msg of messages) {
            if (Array.isArray(msg.content)) {
                const processedContent = await Promise.all(msg.content.map(async item => {
                    if (item.type === 'image' && item.url) {
                        
                        item.url = await this.#refreshImageUrl(item, e);

                        if (safeUrlFormats.includes(item.format)) {
                            return { type: 'image_url', image_url: { url: item.url } };
                        } else {
                            try {
                                console.log(`[+] 不支持的格式 "${item.format}"，转换为WebP: ${item.url}`);
                                const response = await fetch(item.url);
                                if (!response.ok) return null;
                                const buffer = await response.arrayBuffer();
                                const optimized = await this.optimizeImage(Buffer.from(buffer));
                                if (!optimized) {
                                    console.warn('optimizeImage 失败，跳过该图片', item.url);
                                    return null;
                                }
                                return {
                                    type: 'image_url',
                                    image_url: {
                                        url: `data:image/${optimized.format};base64,${optimized.buffer.toString('base64')}`
                                    }
                                };
                            } catch (error) {
                                console.error('图片转换失败:', error);
                                return null;
                            }
                        }
                    }
                    // 移除旧的 image_buffer 逻辑，它是错误的根源
                    return item;
                }));

                processedMessages.push({
                    ...msg,
                    content: processedContent.filter(Boolean)
                });
            } else {
                processedMessages.push(msg);
            }
        }
        return processedMessages;
    }
}