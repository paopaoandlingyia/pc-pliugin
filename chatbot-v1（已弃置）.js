import fs from 'fs';
import path from 'path';
import Redis from 'ioredis';
import config from './lib/config.js';
import { DrawTool } from './tools/DrawTool.js';
import { KimiSearchTool } from './tools/KimiSearchTool.js';
import { APIClient } from './lib/APIClient.js';
import { APILogger } from './lib/APILogger.js';
import { ConversationManager } from './lib/ConversationManager.js';

export class ChatBot extends plugin {
    static redis;
    static MAX_HISTORY_LENGTH = config.bot.maxHistoryLength;
    static BOT_NAME = config.bot.name;
    static CHARACTER_DIR = config.paths.characterDir;
    static apiLogger;
    static apiClient;
    static conversationManager;

    constructor() {
        super({
            name: 'chatbot',
            dsc: 'chatbot',
            event: 'message',
            priority: 5000,
            rule: [
                {
                    reg: '^#对话(开|关)$',
                    fnc: 'handleToggle'
                },
                {
                    reg: '^#重开$',
                    fnc: 'clearUserContext'
                },
                {
                    reg: '^#切模型.*$',
                    fnc: 'handleModelSwitch'
                },
                {
                    reg: '^#切设定.*$',
                    fnc: 'handleCharacterSwitch'
                },
                {
                    reg: '^#当前配置$',
                    fnc: 'showCurrentConfig'
                },
                {
                    reg: '^#工具(开|关)$',
                    fnc: 'handleToolToggle'
                },
                {
                    reg: '^.*',
                    fnc: 'handleMessage',
                    log: false
                }
            ]
        });

        this.config = {
            apiUrl: config.api.url,
            apiKey: config.api.key,
            model: config.model.default,
            defaultCharacter: config.paths.defaultCharacter
        };

        if (!fs.existsSync(ChatBot.CHARACTER_DIR)) {
            fs.mkdirSync(ChatBot.CHARACTER_DIR, { recursive: true });
        }

        this.loadCharacterSetting(this.config.defaultCharacter);

        ChatBot.redis = new Redis({
            host: config.redis.host,
            port: config.redis.port,
            db: config.redis.db
        });

        ChatBot.apiClient = new APIClient(this.config.apiUrl, this.config.apiKey);
        ChatBot.apiLogger = new APILogger(path.join('plugins', 'PC-plugin', 'logs'));
        ChatBot.conversationManager = new ConversationManager(ChatBot.redis, ChatBot.MAX_HISTORY_LENGTH);

        ChatBot.redis.on('error', (err) => {
            console.error('Redis连接错误:', err);
        });
    }

    loadCharacterSetting(characterName) {
        const filePath = path.join(ChatBot.CHARACTER_DIR, `${characterName}.txt`);
        try {
            this.characterSetting = fs.readFileSync(filePath, 'utf-8');
            return true;
        } catch (error) {
            console.error(`加载人设文件失败: ${filePath}`, error);
            return false;
        }
    }

    async handleCharacterSwitch(e) {
        if (e.isGroup && !(await this.checkAdminPermission(e))) {
            await e.reply('只有管理员才能切换人设');
            return true;
        }

        const characterName = e.msg.split('#切设定')[1].trim();
        if (!characterName) {
            await e.reply('请指定要切换的人设名称，例如：#切设定 white');
            return true;
        }

        if (this.loadCharacterSetting(characterName)) {
            const key = e.isGroup ? 
                `group:${e.group_id}:character` : 
                `user:${e.sender.user_id}:character`;
            
            await ChatBot.redis.set(key, characterName);
            await e.reply(`人设已切换为: ${characterName}`);
        } else {
            await e.reply(`切换人设失败: ${characterName}.txt 文件不存在`);
        }
        return true;
    }

    async isUserEnabled(userId) {
        const enabled = await ChatBot.redis.get(`user:${userId}:enabled`);
        return enabled === 'true';
    }

    async setUserEnabled(userId, enabled) {
        await ChatBot.redis.set(`user:${userId}:enabled`, enabled.toString());
    }

    handleMessage = async (e) => {
        // 判断是群聊还是私聊
        const isGroup = e.isGroup;
        
        // 如果功能未启用，直接返回false
        if (!(await this.isEnabled(e))) {
            return false;
        }

        // 修改群聊触发判断逻辑
        if (isGroup) {
            const messageText = e.message.filter(msg => msg.type === 'text')
                .map(msg => msg.text)
                .join('');
            
            const isAtBot = e.atme || e.atBot || (e.at === e.self_id);
            const isCalledByName = messageText.includes(ChatBot.BOT_NAME);

            if (!isAtBot && !isCalledByName) {
                await this.recordMessage(e);
                return false;
            }
        }

        // 处理切换模型等命令
        if (e.msg && e.msg.startsWith('#')) {
            return false;
        }

        let conversation = await ChatBot.conversationManager.getConversation(e);
        
        const newMessage = await this.createNewMessage(e);
        
        conversation = ChatBot.conversationManager.maintainConversationHistory(conversation);
        conversation.push(newMessage);

        try {
            const reply = await this.generateReply(conversation, e);
            if (reply) {
                await this.sendReply(reply, e);
                conversation.push({ role: 'assistant', content: reply });
                await ChatBot.conversationManager.saveConversation(e, conversation);
            }
        } catch (error) {
            console.error('生成回复时发生错误:', error);
            await e.reply(`抱歉，生成回复时出现了问题：${error.message}`);
        }
    }

    async generateReply(conversation, e) {
        const key = e.isGroup ? 
            `group:${e.group_id}:character` : 
            `user:${e.sender.user_id}:character`;
        const currentCharacter = await ChatBot.redis.get(key) || this.config.defaultCharacter;
        
        this.loadCharacterSetting(currentCharacter);
    
        // 获取当前模型
        const currentModel = await ChatBot.redis.get(
            e.isGroup ? `group:${e.group_id}:model` : `user:${e.sender.user_id}:model`
        ) || this.config.model;
    
        // 构建请求参数
        const requestParams = {
            messages: [
                {
                    role: 'system',
                    content: this.characterSetting
                },
                ...conversation
            ],
            model: currentModel
        };
    
        // 检查工具是否启用
        const toolsEnabled = await ChatBot.redis.get(
            e.isGroup ? `group:${e.group_id}:tools_enabled` : `user:${e.sender.user_id}:tools_enabled`
        );
        const isToolsEnabled = toolsEnabled === null ? false : toolsEnabled === 'true';
    
        // 如果工具启用，添加到请求参数中
        if (isToolsEnabled) {
            requestParams.tools = this.getAvailableTools();
            requestParams.tool_choice = "auto";
        }
    
        try {
            // 记录请求
            ChatBot.apiLogger.log(e, 'request', requestParams);
            
            // 发送请求
            const response = await ChatBot.apiClient.generateReply(requestParams);
            
            // 记录响应
            ChatBot.apiLogger.log(e, 'response', response);
    
            const message = response.choices[0].message;
    
            if (message.tool_calls) {
                if (message.content && message.content.trim()) {
                    await this.sendReply(message.content, e);
                }
                
                conversation.push(message);
                
                const toolResults = await Promise.all(
                    message.tool_calls.map(async toolCall => {
                        return await this.executeToolCall(toolCall, e);
                    })
                );
                
                conversation.push(...toolResults);
                
                await ChatBot.conversationManager.saveConversation(e, conversation);
                
                const finalResponse = await this.generateToolResponse(
                    conversation, 
                    currentModel,
                    this.config,
                    e
                );
                
                if (finalResponse) {
                    return finalResponse;
                }
                
                return '抱歉，我在处理结果时遇到了问题。';
            }
    
            return message.content;
        } catch (error) {
            console.error('生成回复时发生错误:', error);
            throw error;
        }
    }

    async sendReply(reply, e) {
        if (!reply) return;

        try {
            const trimmedReply = this.trimExcessiveNewlines(reply);
            
            if (e.isGroup) {
                const processedReply = await this.processReply(trimmedReply, e);
                await e.reply(processedReply);
            } else {
                await e.reply(trimmedReply);
            }
        } catch (error) {
            console.error('发送回复时出错:', error);
        }
    }

    createNewMessage = async (e) => {
        const timestamp = new Date().toLocaleString('zh-CN', {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false
        });

        // 处理引用消息
        let quotedContent = '';
        const replyMessage = e.message.find(msg => msg.type === 'reply');
        if (replyMessage) {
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
                        // 处理文本内容
                        const textContent = quotedMsg
                            .filter(msg => msg.type === 'text')
                            .map(msg => msg.text)
                            .join('');
                        
                        // 检查是否包含图片
                        const hasImage = quotedMsg.some(msg => msg.type === 'image');
                        
                        quotedContent = textContent + (hasImage ? ' [图片]' : '');
                    }
                }
            } catch (error) {
                console.error('获取引用消息失败:', error);
            }
        }

        // 处理图片
        const imageBase64 = await this.processImageFromMessage(e);
        
        // 处理完整消息
        let content = '';
        if (e.message && Array.isArray(e.message)) {
            content = await Promise.all(e.message.map(async msg => {
                if (msg.type === 'text') {
                    return msg.text;
                } else if (msg.type === 'at') {
                    if (String(msg.qq) === String(e.self_id)) {
                        return `@${ChatBot.BOT_NAME}`;
                    } else {
                        let name = msg.qq;
                        try {
                            if (e.group) {
                                // 从 gml 获取群成员信息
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
                }
                return '';
            }));
            content = content.join('').trim();
        } else {
            content = e.msg || '';
        }

        // 构建最终消息
        if (e.isGroup) {
            const nickname = e.sender.card || e.sender.nickname;
            const userId = e.sender.user_id;
            let formattedContent = `[${timestamp}] ${nickname}(${userId}): `;
            
            // 添加引用内容（如果有）
            if (quotedContent) {
                formattedContent += `\n> ${quotedContent}\n`;
            }
            
            formattedContent += content || '[图片]';
            
            if (imageBase64) {
                return {
                    role: 'user',
                    content: [
                        {
                            type: 'text',
                            text: formattedContent
                        },
                        {
                            type: 'image_url',
                            image_url: {
                                url: `data:image/jpeg;base64,${imageBase64}`
                            }
                        }
                    ]
                };
            }
            
            return { 
                role: 'user', 
                content: formattedContent 
            };
        } else {
            // 私聊保持原有格式
            if (imageBase64) {
                return {
                    role: 'user',
                    content: [
                        {
                            type: 'text',
                            text: content || '[图片]'
                        },
                        {
                            type: 'image_url',
                            image_url: {
                                url: `data:image/jpeg;base64,${imageBase64}`
                            }
                        }
                    ]
                };
            }
            
            return { role: 'user', content: content };
        }
    }

    processImageFromMessage = async (e) => {
        if (!e.message) return null;
        
        // 查找消息中的图片
        const imgMsg = e.message.find(msg => 
            msg.type === 'image' || 
            (msg.type === 'CQ:image' && msg.url)
        );
        
        if (imgMsg) {
            try {
                const response = await fetch(imgMsg.url);
                if (!response.ok) {
                    throw new Error(`获取图片失败: ${response.status}`);
                }
                const buffer = await response.arrayBuffer();
                return Buffer.from(buffer).toString('base64');
            } catch (error) {
                console.error('处理图片时出错:', error);
                return null;
            }
        }
        return null;
    }

    handleToggle = async (e) => {
        // 群聊场景下的权限检查
        if (e.isGroup && !(await this.checkAdminPermission(e))) {
            await e.reply('只有管理员才能操作此命令');
            return true;
        }

        const key = e.isGroup ? 
            `group:${e.group_id}:enabled` : 
            `private:${e.sender.user_id}:enabled`;
        
        // 获取当前状态
        const currentStatus = await ChatBot.redis.get(key);
        const isCurrentlyEnabled = currentStatus === null ? true : currentStatus === 'true';
        
        // 判断要切换的状态
        const wantToEnable = e.msg.includes('开');
        
        // 如果当前状态与要切换的状态相同，给出提示
        if (wantToEnable === isCurrentlyEnabled) {
            const scene = e.isGroup ? '群聊' : '私聊';
            const status = wantToEnable ? '开启' : '关闭';
            await e.reply(`${scene}对话功能已经处于${status}状态`);
            return true;
        }

        // 切换状态
        await ChatBot.redis.set(key, wantToEnable.toString());
        const scene = e.isGroup ? '群聊' : '私聊';
        await e.reply(`${scene}对话功能已${wantToEnable ? '开启' : '关闭'}`);
        return true;
    }

    handleModelSwitch = async (e) => {
        // 群聊需要管理员权限
        if (e.isGroup && !(await this.checkAdminPermission(e))) {
            await e.reply('只有管理员能切换模型');
            return true;
        }

        const newModel = e.msg.split('#切模型')[1].trim();
        if (!newModel) {
            await e.reply('请指定要切换的模型名称，例如：#切模型gpt');
            return false;
        }

        // 根据群聊/私聊使用不同的key
        const key = e.isGroup ? 
            `group:${e.group_id}:model` : 
            `user:${e.sender.user_id}:model`;
        
        await ChatBot.redis.set(key, newModel);
        await e.reply(`模型已切换为 ${newModel}`);
        return true;
    }

    async checkAdminPermission(e) {
        if (!e.isGroup) return true;
        return config.bot.adminList.includes(e.sender.user_id.toString());
    }

    async isEnabled(e) {
        const key = e.isGroup ? 
            `group:${e.group_id}:enabled` : 
            `private:${e.sender.user_id}:enabled`;
        
        const enabled = await ChatBot.redis.get(key);
        // 如果没设置过，默认为开启状态
        return enabled === null ? true : enabled === 'true';
    }

    async recordMessage(e) {
        let conversation = await ChatBot.conversationManager.getConversation(e);
        const newMessage = await this.createNewMessage(e);
        
        conversation = ChatBot.conversationManager.maintainConversationHistory(conversation);
        conversation.push(newMessage);
        
        await ChatBot.conversationManager.saveConversation(e, conversation);
    }

    async processReply(reply, e) {
        if (typeof reply !== 'string') {
            console.error('processReply 收到非字符串类型的回复:', reply);
            return reply;
        }

        try {
            const groupMembers = e.bot.gml.get(e.group_id);
            if (!groupMembers) {
                return reply;
            }

            // 构建昵称到用户ID的映射
            const nicknameMap = new Map();
            for (const [userId, member] of groupMembers) {
                const nickname = member.card || member.nickname;
                nicknameMap.set(nickname, userId);
            }

            // 按昵称长度降序排序，避免昵称匹配到长昵称的一部分
            const nicknames = Array.from(nicknameMap.keys()).sort((a, b) => b.length - a.length);

            // 处理文本中的@
            let segments = [];
            let remainingText = reply;

            while (remainingText.length > 0) {
                const atIndex = remainingText.indexOf('@');
                if (atIndex === -1) {
                    if (remainingText.length > 0) {
                        segments.push(remainingText);
                    }
                    break;
                }

                // 添加@之前的文本
                if (atIndex > 0) {
                    segments.push(remainingText.substring(0, atIndex));
                }

                // 查找匹配的昵称
                let matched = false;
                for (const nickname of nicknames) {
                    if (remainingText.startsWith(`@${nickname}`, atIndex)) {
                        const userId = nicknameMap.get(nickname);
                        if (userId) {
                            segments.push(segment.at(userId));
                            remainingText = remainingText.substring(atIndex + nickname.length + 1);
                            matched = true;
                            break;
                        }
                    }
                }

                // 果没有匹配到昵称，保原始的@
                if (!matched) {
                    segments.push('@');
                    remainingText = remainingText.substring(atIndex + 1);
                }
            }

            return segments;
        } catch (error) {
            console.error('处理@消息时出错:', error);
            return reply;
        }
    }

    // 添加显示当前配置的方法
    async showCurrentConfig(e) {
        const key = e.isGroup ? 
            `group:${e.group_id}` : 
            `user:${e.sender.user_id}`;
            
        const currentModel = await ChatBot.redis.get(`${key}:model`) || this.config.model;
        const currentCharacter = await ChatBot.redis.get(`${key}:character`) || this.config.defaultCharacter;
        const toolsEnabled = await ChatBot.redis.get(`${key}:tools_enabled`);
        const isToolsEnabled = toolsEnabled === null ? false : toolsEnabled === 'true';
        
        let configInfo = [
            '当前配置信息：',
            `当前模型：${currentModel}`,
            `当前人设：${currentCharacter}`,
            `工具状态：${isToolsEnabled ? '开启' : '关闭'}`
        ].join('\n');

        await e.reply(configInfo);
        return true;
    }

    // 新增：获取可用工具列表
    getAvailableTools() {
        const drawTool = new DrawTool();
        const kimiSearchTool = new KimiSearchTool();
        return [
            drawTool.getSchema(),
            kimiSearchTool.getSchema()
        ];
    }

    // 新增：执行工具调用
    async executeToolCall(toolCall, e) {
        const { name, arguments: args } = toolCall.function;
        const parsedArgs = JSON.parse(args);
        
        let tool;
        switch (name) {
            case 'draw':
                tool = new DrawTool();
                break;
            case 'kimisearch':
                tool = new KimiSearchTool();
                break;
            default:
                throw new Error(`Unknown tool: ${name}`);
        }
        
        try {
            const result = await tool.execute(parsedArgs, e, toolCall.id);
            // 由于AbstractTool.execute已经返回了完整的格式，这里直接返回result
            return result;
        } catch (error) {
            console.error(`Tool execution failed:`, error);
            // 保持错误返回的格式一致
            return {
                role: 'tool',
                tool_call_id: toolCall.id,
                name: name,
                content: `Tool execution failed: ${error.message}`
            };
        }
    }

    async generateToolResponse(conversation, model, config, e, depth = 0) {
        const MAX_TOOL_CALLS = 3; // 最大工具调用次数
    
        if (depth >= MAX_TOOL_CALLS) {
            return "工具好像不太好用呢，我来直接回答吧";
        }
    
        try {
            const requestParams = {
                model: model,
                messages: [
                    {
                        role: 'system',
                        content: this.characterSetting
                    },
                    ...conversation
                ],
                tools: this.getAvailableTools(),
                tool_choice: "auto"
            };
    
            // 记录请求
            ChatBot.apiLogger.log(e, 'request', requestParams);
            
            const response = await ChatBot.apiClient.generateReply(requestParams);
            
            // 记录响应
            ChatBot.apiLogger.log(e, 'response', response);
    
            const message = response.choices[0].message;
    
            if (message.tool_calls) {
                if (message.content && message.content.trim()) {
                    await this.sendReply(message.content, e);
                }
                
                conversation.push(message);
                
                const toolResults = await Promise.all(
                    message.tool_calls.map(async toolCall => {
                        return await this.executeToolCall(toolCall, e);
                    })
                );
                
                conversation.push(...toolResults);
                
                await ChatBot.conversationManager.saveConversation(e, conversation);
                
                return await this.generateToolResponse(
                    conversation,
                    model,
                    config,
                    e,
                    depth + 1
                );
            }
    
            return message.content;
        } catch (error) {
            console.error('获取工具执行后的响应失败:', error);
            return '好像有点问题，帮我看看日志啦';
        }
    }

    trimExcessiveNewlines(content) {
        if (typeof content !== 'string') return content;
        return content
            .replace(/^\n+/, '')
            .replace(/\n+$/, '')
            .replace(/\n{3,}/g, '\n\n');
    }

    // 添加工具开关处理函数
    async handleToolToggle(e) {
        // 群聊场景下的权限检查
        if (e.isGroup && !(await this.checkAdminPermission(e))) {
            await e.reply('只有管理员才能操作此命令');
            return true;
        }

        const key = e.isGroup ? 
            `group:${e.group_id}:tools_enabled` : 
            `user:${e.sender.user_id}:tools_enabled`;
        
        // 获取当前状态
        const currentStatus = await ChatBot.redis.get(key);
        const isCurrentlyEnabled = currentStatus === null ? false : currentStatus === 'true';
        
        // 判断要切换的状态
        const wantToEnable = e.msg.includes('开');
        
        // 如果当前状态与要切换的状态相同，给出提示
        if (wantToEnable === isCurrentlyEnabled) {
            const status = wantToEnable ? '开启' : '关闭';
            await e.reply(`工具功能已经处于${status}状态`);
            return true;
        }

        // 切换状态
        await ChatBot.redis.set(key, wantToEnable.toString());
        await e.reply(`工具功能已${wantToEnable ? '开启' : '关闭'}`);
        return true;
    }

    clearUserContext = async (e) => {
        if (e.isGroup && !(await this.checkAdminPermission(e))) {
            await e.reply('只有管理员才能重置对话');
            return true;
        }

        const key = e.isGroup ? 
            `group:${e.group_id}:conversation` : 
            `private:${e.sender.user_id}:conversation`;
        
        // 清除对话历史
        await ChatBot.redis.del(key);

        // 使用静态实例清除日志文件
        ChatBot.apiLogger.clearLog(e);

        await e.reply('对话已重置，开始新的对话。');
        return true;
    }
}
