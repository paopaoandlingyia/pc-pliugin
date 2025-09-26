import Redis from 'ioredis';
import config from './lib/config.js';
import { APIClient } from './lib/APIClient.js';
import { KeyManager } from './lib/KeyManager.js';
import sharp from 'sharp';
import fs from 'fs';

export class RunBot extends plugin {
    static redis = new Redis(config.redis);
    static apiClient = new APIClient(config.api.url, config.api.key);

    constructor() {
        super({
            name: 'runbot',
            rule: [
                {
                    reg: '^#run切设定.*$',
                    fnc: 'handleCharacterSwitch'
                },
                {
                    reg: '^#run切模型.*$',
                    fnc: 'handleModelSwitch'
                },
                {
                    reg: '^#run配置$',
                    fnc: 'showConfig'
                },
                {
                    reg: '^#run[\\s\\S]*$',
                    fnc: 'handleMessage'
                }
            ]
        });
        this.botName = 'RunBot';
        this.defaultModel = config.model.default;
    }

    async handleMessage(e) {
        try {
            const { modelName, textContent, images } = await this.parseMessageContent(e);
            
            const requestParams = await this.buildRequestParams(e, modelName, textContent, images);
            
            const response = await this.constructor.apiClient.generateReply(requestParams);
            await this.sendResponse(e, response);
        } catch (error) {
            console.error('消息处理失败:', error);
            await e.reply(`请求处理失败: ${error.message}`);
        }
    }

    async parseMessageContent(e) {
        const rawText = e.message
            .filter(msg => msg.type === 'text')
            .map(msg => msg.text)
            .join('')
            .trim()                    // 先去除前后空格
            .replace(/^#run\s*/, '')  // 再替换开头的 #run
            .trim();                   // 最后再次去除可能产生的空格

        if (rawText.startsWith('切模型')) {
            return this.handleModelSwitch(e);
        }

        let modelName, textContent;
        if (rawText.includes('|')) {
            const parts = rawText.split('|');
            modelName = parts[0].trim();
            textContent = parts.slice(1).join('|').trim();
        } else {
            modelName = await this.getCurrentModel(e);
            textContent = rawText;
        }

        const { quotedContent, currentImages } = await this.processMultimedia(e);
        const fullContent = quotedContent.text ? `> ${quotedContent.text}\n${textContent}` : textContent;

        return {
            modelName: modelName || this.defaultModel,
            textContent: fullContent,
            images: [...quotedContent.images, ...currentImages]
        };
    }

    async getCurrentModel(e) {
        const key = KeyManager.getRunModelKey(e);
        return await this.constructor.redis.get(key) || this.defaultModel;
    }

    async handleModelSwitch(e) {
        const newModel = e.msg.split('#run切模型')[1].trim();
        if (!newModel) {
            await e.reply('请指定要切换的模型名称，例如：#run切模型 gpt-4');
            return true;
        }

        const key = KeyManager.getRunModelKey(e);
        await this.constructor.redis.set(key, newModel);
        await e.reply(`Run 模式模型已切换为 ${newModel}`);
        return true;
    }

    async buildRequestParams(e, modelName, content, images) {
        // 获取当前人设内容
        const characterName = await this.constructor.redis.get(
            KeyManager.getRunCharacterKey(e)
        ) || config.paths.defaultCharacter;
        
        const characterContent = this.loadCharacterSetting(characterName);

        // 根据人设内容决定是否添加system消息
        const systemMessage = characterContent?.trim() ? {
            role: 'system',
            content: characterContent
        } : null;

        return {
            model: modelName,
            messages: [
                ...(this.noSystem || !systemMessage ? [] : [systemMessage]),
                {
                    role: 'user',
                    content: this.buildMultimodalContent(content, images)
                }
            ],
            stream: false,
        };
    }

    async showConfig(e) {
        const currentModel = await this.getCurrentModel(e);
        const currentCharacter = await this.constructor.redis.get(
            KeyManager.getRunCharacterKey(e)
        ) || config.paths.defaultCharacter;

        const configInfo = [
            'Run 模式当前配置：',
            `模型: ${currentModel}`,
            `人设: ${currentCharacter}`
        ].join('\n');

        await e.reply(configInfo);
    }

    async handleCharacterSwitch(e) {
        const characterName = e.msg.split('#run切设定')[1].trim();
        if (!characterName) {
            await e.reply('请指定要切换的人设名称，例如：#run切设定 white');
            return true;
        }

        const characterContent = this.loadCharacterSetting(characterName);
        if (characterContent === null) {
            await e.reply(`切换Run模式人设失败: ${characterName}.txt 文件不存在`);
            return true;
        }

        const key = KeyManager.getRunCharacterKey(e);
        await this.constructor.redis.set(key, characterName);
        await e.reply(`Run模式人设已切换为: ${characterName}`);
        return true;
    }

    async processMultimedia(e) {
        const quotedContent = await this.processQuotedMessage(e);
        const currentImages = await this.processCurrentImages(e);
        const textContent = await this.processTextContent(e, quotedContent.text);
        
        return {
            quotedContent,
            currentImages
        };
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
                        try {
                            const response = await fetch(msg.url);
                            if (!response.ok) continue;
                            const buffer = await response.arrayBuffer();
                            images.push(Buffer.from(buffer).toString('base64'));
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

    async processCurrentImages(e) {
        const imgMsgs = e.message.filter(msg => 
            msg.type === 'image' || 
            (msg.type === 'CQ:image' && msg.url)
        );
        
        const images = [];
        for (const imgMsg of imgMsgs) {
            try {
                const response = await fetch(imgMsg.url);
                if (!response.ok) continue;
                const buffer = await response.arrayBuffer();
                const optimizedBuffer = await sharp(Buffer.from(buffer))
                    .resize(1024, 1024, { fit: 'inside' })
                    .jpeg({ quality: 85 })
                    .toBuffer();
                images.push(optimizedBuffer.toString('base64'));
            } catch (error) {
                console.error('图片处理失败:', error);
            }
        }
        return images;
    }

    async processTextContent(e, quotedText) {
        let content = e.message
            .filter(msg => msg.type === 'text')
            .map(msg => msg.text)
            .join('')
            .replace(/^#run\s*/, '')
            .trim();

        if (quotedText) {
            content = `> ${quotedText}\n${content}`;
        }
        return content;
    }

    buildMultimodalContent(text, images) {
        const content = [];
        if (text) content.push({ type: 'text', text });
        images.forEach(image => {
            content.push({
                type: 'image_url',
                image_url: { url: `data:image/jpeg;base64,${image}` }
            });
        });
        return content.length > 1 ? content : text;
    }

    loadCharacterSetting(characterName) {
        try {
            const filePath = `${config.paths.characterDir}/${characterName}.txt`;
            if (!fs.existsSync(filePath)) {
                return null;
            }
            const content = fs.readFileSync(filePath, 'utf-8');
            return content.trim();
        } catch (error) {
            console.error('加载人设失败:', error);
            return null;
        }
    }

    async sendResponse(e, response) {
        try {
            const message = response.choices?.[0]?.message;
            if (message?.content) {
                await e.reply(message.content);
            } else {
                await e.reply('收到空响应，请稍后重试');
            }
        } catch (err) {
            console.error('发送回复失败:', err);
            await e.reply('消息发送失败');
        }
    }
} 
