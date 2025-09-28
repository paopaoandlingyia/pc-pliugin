import fs from 'fs';
import path from 'path';
import Redis from 'ioredis';
import config from './lib/config.js';
import { APIClient } from './lib/APIClient.js';
import { APILogger } from './lib/APILogger.js';
import { ConversationManager } from './lib/ConversationManager.js';
import { KeyManager } from './lib/KeyManager.js';
import { wrapWithAdminCheck, wrapWithErrorHandler } from './lib/decorators.js';
import { MessageProcessor } from './lib/MessageProcessor.js';
import { ToolManager } from './lib/ToolManager.js';
import { initializeTools } from './tools/tool-initializers.js';

export class ChatBot extends plugin {
    static instance = null;
    static redis;
    static MAX_HISTORY_LENGTH = config.bot.maxHistoryLength;
    static BOT_NAME = config.bot.name;
    static CHARACTER_DIR = config.paths.characterDir;
    static apiLogger;
    static apiClient;
    static conversationManager;
    static messageProcessor;
    static toolManager;

    constructor() {
        // 如果已经有实例，直接返回
        if (ChatBot.instance) {
            return ChatBot.instance;
        }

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
                    reg: '^#全部重开$',
                    fnc: 'clearAllContexts'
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
                    reg: '^#again$',
                    fnc: 'handleAgain'
                },
                {
                    reg: '^.*',
                    fnc: 'handleMessage',
                    log: false
                }
            ]
        });

        // 保存实例
        ChatBot.instance = this;

        // 并行执行初始化
        Promise.all([
            this.initializeConfig(),
            this.initializeServices(),
            this.initializeTools()
        ]).catch(error => {
            console.error('初始化失败:', error);
        });

        this.wrapAdminMethods();
    }

    async initializeConfig() {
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
    }

    async initializeServices() {
        // 如果已经存在有效的Redis连接，直接复用
        if (!ChatBot.redis || ChatBot.redis.status !== 'ready') {
            ChatBot.redis = new Redis({
                host: config.redis.host,
                port: config.redis.port,
                db: config.redis.db
            });

            ChatBot.redis.on('error', (err) => {
                console.error('Redis连接错误:', err);
            });
        }

        ChatBot.apiClient = new APIClient(this.config.apiUrl, this.config.apiKey);
        ChatBot.apiLogger = new APILogger(path.join('plugins', 'PC-plugin', 'logs'));
        ChatBot.conversationManager = new ConversationManager(ChatBot.redis, ChatBot.MAX_HISTORY_LENGTH);
        ChatBot.messageProcessor = new MessageProcessor(ChatBot.redis, ChatBot.conversationManager, ChatBot.apiLogger, config);
        ChatBot.messageProcessor.setBotName(ChatBot.BOT_NAME);
    }

    async initializeTools() {
        // 如果已经初始化过，直接返回
        if (ChatBot.toolManager && ToolManager.isInitialized) {
            return;
        }

        // 先确保清除旧实例，避免状态残留
        ToolManager.clearInstance();
        ChatBot.toolManager = ToolManager.getInstance();
        
        const toolsDir = path.resolve(process.cwd(), 'plugins', 'PC-plugin', 'tools');
        await ChatBot.toolManager.loadTools(toolsDir);
        
        // 初始化所有需要回调的工具
        initializeTools(this);
    }

    wrapAdminMethods() {
        this.handleToggle = wrapWithErrorHandler(wrapWithAdminCheck(this.handleToggle.bind(this)));
        this.handleModelSwitch = wrapWithErrorHandler(wrapWithAdminCheck(this.handleModelSwitch.bind(this)));
        this.handleToolToggle = wrapWithErrorHandler(wrapWithAdminCheck(this.handleToolToggle.bind(this)));
        this.clearUserContext = wrapWithErrorHandler(wrapWithAdminCheck(this.clearUserContext.bind(this)));
        this.clearAllContexts = wrapWithErrorHandler(wrapWithAdminCheck(this.clearAllContexts.bind(this)));
        this.handleCharacterSwitch = wrapWithErrorHandler(wrapWithAdminCheck(this.handleCharacterSwitch.bind(this)));
    }

    handleMessage = async (e) => {
        if (!(await this.isEnabled(e))) {
            return false;
        }

        // 记录消息，不需要锁
        if (e.isGroup) {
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

        if (e.msg && e.msg.startsWith('#')) {
            return false;
        }

        try {
            // 检查是否正在处理中
            const processingKey = `processing:${e.isGroup ? `group:${e.group_id}` : `private:${e.sender.user_id}`}`;
            const isProcessing = await ChatBot.redis.get(processingKey);

            if (isProcessing) {
                return false;
            }

            // 设置处理中标记，30秒过期
            await ChatBot.redis.set(processingKey, '1', 'EX', 30);

            try {
                // 先处理当前消息
                await ChatBot.messageProcessor.processMessage(e);
                
                // 获取更新后的对话历史
                const conversation = await ChatBot.conversationManager.getConversation(e);
                
                // 生成回复
                const response = await this.generateReply(conversation, e);
                
                // 如果返回 null，说明 AI 决定不回复
                if (response === null) {
                    return false;
                }
                
                return true;
            } catch (error) {
                console.error('处理消息时出错:', error);
                await e.reply(`${error.message}`);
                return true;
            } finally {
                // 清除处理中标记
                await ChatBot.redis.del(processingKey);
            }
        } catch (error) {
            console.error('消息处理发生错误:', error);
            return false;
        }
    }

    async buildRequestParams(conversation, e) {
        try {
            // 并行执行所有Redis查询
            const [currentCharacter, currentModel, isToolsEnabled] = await Promise.all([
                ChatBot.redis.get(KeyManager.getCharacterKey(e)),
                ChatBot.redis.get(KeyManager.getModelKey(e)),
                ChatBot.toolManager.isToolsEnabled(e, ChatBot.redis)
            ]);
            
            const characterToLoad = currentCharacter || this.config.defaultCharacter;
            this.loadCharacterSetting(characterToLoad);
            const modelToUse = currentModel || this.config.model;

            const requestParams = {
                messages: [
                    ...(this.noSystem ? [] : [{ role: 'system', content: this.characterSetting }]),
                    ...await ChatBot.messageProcessor.prepareMessagesForAPI(conversation, e)
                ],
                model: modelToUse,
                stream: false
            };

            // 同步等待工具列表
            if (isToolsEnabled) {
                const availableTools = await ChatBot.toolManager.getAvailableTools();
                if (availableTools && availableTools.length > 0) {
                    requestParams.tools = availableTools;
                    requestParams.tool_choice = "auto";
                }
            }

            return requestParams;
        } catch (error) {
            console.error('构建请求参数时出错:', error);
            throw error;
        }
    }

    /**
     * 生成回复的入口方法
     */
    async generateReply(conversation, e, shouldRecord = true) {
        try {
            const requestParams = await this.buildRequestParams(conversation, e);
            
            ChatBot.apiLogger.log(e, 'request', requestParams);
            const response = await ChatBot.apiClient.generateReply(requestParams);
            ChatBot.apiLogger.log(e, 'response', response);

            const message = response.choices[0].message;
            
            // 如果有工具调用但没有内容，则添加 content: "" 以兼容API标准
            if (message.tool_calls && !message.content) {
                message.content = "";
            }

            // 处理完全空消息的情况
            if ((!message.content || message.content.trim() === '') &&
                (!message.tool_calls || message.tool_calls.length === 0)) {
                message.content = ' ';
            }

            // 处理工具调用链
            return await this.processToolChain({
                initialConversation: conversation,
                currentMessage: message,
                event: e,
                shouldRecord,
                depth: 0
            });
        } catch (error) {
            console.error(`生成回复出错: ${error.message}`);
            // 记录API错误到apiLogger
            ChatBot.apiLogger.log(e, 'error', {
                error: error.message,
                stack: error.stack,
                timestamp: new Date().toISOString()
            });
            const errorMessage = "生成回复时出错，请稍后再试";
            await this.sendReply(errorMessage, e);
            
            return { role: 'assistant', content: errorMessage };
        }
    }

    /**
     * 统一处理工具调用链
     */
    async processToolChain({
        initialConversation,
        currentMessage,
        event,
        shouldRecord = true,
        depth = 0,
        toolChainMessages = []
    }) {
        const MAX_TOOL_CALLS = 5;
        const currentChain = [...toolChainMessages, currentMessage];
        
        // 检查递归深度
        if (depth >= MAX_TOOL_CALLS) {
            const message = "工具调用次数已达上限，停止继续调用";
            await this.sendReply(message, event);
            
            if (depth === 0 && shouldRecord) {
                await this.saveToolChain([...currentChain, { role: 'assistant', content: message }], event);
            }
            
            return { role: 'assistant', content: message };
        }
        
        // 立即显示消息内容
        if (currentMessage.content && currentMessage.content.trim() !== ' ') {
            await this.sendReply(currentMessage.content, event);
        }
        
        // 处理工具调用
        if (currentMessage.tool_calls && currentMessage.tool_calls.length > 0) {
            // 确保工具调用ID
            currentMessage.tool_calls = currentMessage.tool_calls.map((tool, i) => 
                tool.id && tool.id.trim() ? tool : { ...tool, id: `call_${Date.now()}_${i}` }
            );
            
            // 执行工具调用
            const toolResults = await Promise.all(
                currentMessage.tool_calls.map(tool => ChatBot.toolManager.executeTool(tool, event))
            );
            
            // 更新对话和工具链
            const updatedConversation = [...initialConversation, currentMessage, ...toolResults];
            const updatedChain = [...currentChain, ...toolResults];
            
            try {
                // 请求下一轮回复
                // 请求下一轮回复
                const requestParams = await this.buildRequestParams(updatedConversation, event);
                ChatBot.apiLogger.log(event, 'request', requestParams);
                const response = await ChatBot.apiClient.generateReply(requestParams);
                ChatBot.apiLogger.log(event, 'response', response);
                
                const nextMessage = response.choices[0].message;
                // 如果有工具调用但没有内容，则添加 content: ""
                if (nextMessage.tool_calls && !nextMessage.content) {
                    nextMessage.content = "";
                }
                
                if ((!nextMessage.content || nextMessage.content.trim() === '') &&
                    (!nextMessage.tool_calls || nextMessage.tool_calls.length === 0)) {
                    nextMessage.content = ' ';
                }
                
                // 递归处理
                const result = await this.processToolChain({
                    initialConversation: updatedConversation,
                    currentMessage: nextMessage,
                    event,
                    shouldRecord, 
                    depth: depth + 1,
                    toolChainMessages: updatedChain
                });
                
                // 最外层存储工具链 - 需要将最终结果加入到工具链中
                if (depth === 0 && shouldRecord) {
                    // 清除现有对话并保存完整链条
                    await ChatBot.conversationManager.clearConversation(event);
                    for (const msg of [...initialConversation, ...updatedChain, result]) {
                        await ChatBot.conversationManager.appendMessage(event, msg);
                    }
                }
                
                return result;
            } catch (error) {
                console.error(`工具响应处理错误: ${error.message}`);
                // 记录工具调用错误到apiLogger
                ChatBot.apiLogger.log(event, 'tool_error', {
                    error: error.message,
                    stack: error.stack,
                    timestamp: new Date().toISOString(),
                    depth: depth
                });
                const errorMessage = "处理工具调用时出错，请稍后再试";
                await this.sendReply(errorMessage, event);
                
                return { role: 'assistant', content: errorMessage };
            }
        } else {
            // 没有工具调用，处理完成
            if (depth === 0 && shouldRecord) {
                await this.saveToolChain(currentChain, event);
            }
            
            return currentMessage;
        }
    }

    /**
     * 将工具调用链保存到Redis
     */
    async saveToolChain(messages, event) {
        if (!messages || messages.length === 0) return;
        
        for (const msg of messages) {
            await ChatBot.conversationManager.appendMessage(event, msg);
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

    async handleToggle(e) {
        const key = KeyManager.getEnabledKey(e);
        const currentStatus = await ChatBot.redis.get(key);
        const isCurrentlyEnabled = currentStatus === null ? true : currentStatus === 'true';
        const wantToEnable = e.msg.includes('开');
        
        if (wantToEnable === isCurrentlyEnabled) {
            const scene = e.isGroup ? '群聊' : '私聊';
            const status = wantToEnable ? '开启' : '关闭';
            await e.reply(`${scene}对话功能已经处于${status}状态`);
            return true;
        }

        await ChatBot.redis.set(key, wantToEnable.toString());
        const scene = e.isGroup ? '群聊' : '私聊';
        await e.reply(`${scene}对话功能已${wantToEnable ? '开启' : '关闭'}`);
        return true;
    }

    async handleModelSwitch(e) {
        const newModel = e.msg.split('#切模型')[1].trim();
        if (!newModel) {
            await e.reply('请指定要切换的模型名称，例如：#切模型gpt');
            return false;
        }

        const key = KeyManager.getModelKey(e);
        await ChatBot.redis.set(key, newModel);
        await e.reply(`模型已切换为 ${newModel}`);
        return true;
    }

    async checkAdminPermission(e) {
        if (!e.isGroup) return true;
        return config.bot.adminList.includes(e.sender.user_id.toString());
    }

    async isEnabled(e) {
        const key = KeyManager.getEnabledKey(e);
        const enabled = await ChatBot.redis.get(key);
        return enabled === null ? true : enabled === 'true';
    }

    async recordMessage(e) {
        await ChatBot.messageProcessor.processMessage(e);
    }

    async processReply(reply, e) {
        if (typeof reply !== 'string') {
            console.error('processReply 收到非字符串类型的回复:', reply);
            return reply;
        }

        try {

            if (!reply.includes('@')) {
                return reply;
            }

            if (!e.isGroup || !e.bot.gml) {
                return reply;
            }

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
        const currentModel = await ChatBot.redis.get(KeyManager.getModelKey(e)) || this.config.model;
        const currentCharacter = await ChatBot.redis.get(KeyManager.getCharacterKey(e)) || this.config.defaultCharacter;
        const toolsEnabled = await ChatBot.redis.get(KeyManager.getToolsEnabledKey(e));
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

    trimExcessiveNewlines(content) {
        if (typeof content !== 'string') return content;
        return content
            .replace(/^\n+/, '')
            .replace(/\n+$/, '')
            .replace(/\n{3,}/g, '\n\n');
    }

    async handleToolToggle(e) {
        const key = KeyManager.getToolsEnabledKey(e);
        const currentStatus = await ChatBot.redis.get(key);
        const isCurrentlyEnabled = currentStatus === null ? false : currentStatus === 'true';
        const wantToEnable = e.msg.includes('开');
        
        if (wantToEnable === isCurrentlyEnabled) {
            const status = wantToEnable ? '开启' : '关闭';
            await e.reply(`工具功能已经处于${status}状态`);
            return true;
        }

        await ChatBot.redis.set(key, wantToEnable.toString());
        await e.reply(`工具功能已${wantToEnable ? '开启' : '关闭'}`);
        return true;
    }

    async clearUserContext(e) {
        const key = KeyManager.getConversationKey(e);
        await ChatBot.redis.del(key);
        ChatBot.apiLogger.clearLog(e);
        await e.reply('对话已重置，开始新的对话。');
        return true;
    }

    loadCharacterSetting(characterName) {
    const filePath = path.join(ChatBot.CHARACTER_DIR, `${characterName}.txt`);
    try {
        const fileContent = fs.readFileSync(filePath, 'utf-8');
        if (fileContent.trim() === '') {
            this.characterSetting = null;
            this.noSystem = true;
        } else {
            this.characterSetting = fileContent;
            this.noSystem = false;
        }
        return true;
    } catch (error) {
        console.error(`加载人设文件失败: ${filePath}`, error);
        this.characterSetting = null;
        this.noSystem = true;
        return false;
    }
}


    async handleCharacterSwitch(e) {
        const characterName = e.msg.split('#切设定')[1].trim();
        if (!characterName) {
            await e.reply('请指定要切换的人设名称，例如：#切设定 white');
            return true;
        }

        if (this.loadCharacterSetting(characterName)) {
            const key = KeyManager.getCharacterKey(e);
            await ChatBot.redis.set(key, characterName);
            await e.reply(`人设已切换为: ${characterName}`);
        } else {
            await e.reply(`切换人设失败: ${characterName}.txt 文件不存在`);
        }
        return true;
    }

    async clearAllContexts(e) {
        try {
            // 使用正确的键模式来查找对话记录
            const patterns = [
                'private:*:conversation',
                'group:*:conversation'
            ];
            
            let allKeys = [];
            for (const pattern of patterns) {
                const keys = await ChatBot.redis.keys(pattern);
                allKeys = allKeys.concat(keys);
            }
            
            if (allKeys.length > 0) {
                // 删除所有匹配的键
                await ChatBot.redis.del(...allKeys);
                await e.reply(`已清除 ${allKeys.length} 条对话记录，开始新的对话。`);
            } else {
                await e.reply('没有找到任何对话记录。');
            }
        } catch (error) {
            console.error('清除所有对话记录时出错:', error);
            await e.reply('清除对话记录时发生错误，请查看日志。');
        }
        return true;
    }

    async handleAgain(e) {
        try {
            // 检查是否正在处理中
            const processingKey = `processing:${e.isGroup ? `group:${e.group_id}` : `private:${e.sender.user_id}`}`;
            const isProcessing = await ChatBot.redis.get(processingKey);

            if (isProcessing) {
                await e.reply('我还在思考上一个问题呢，请稍等~');
                return true;
            }

            // 获取对话历史
            const conversation = await ChatBot.conversationManager.getConversation(e);
            
            if (!conversation || conversation.length === 0) {
                await e.reply('没有可以重新生成的对话记录');
                return true;
            }

            // 设置处理中标记
            await ChatBot.redis.set(processingKey, '1', 'EX', 30);

            try {
                // 检查最后一条消息类型
                const lastMessage = conversation[conversation.length - 1];
                
                if (lastMessage.role === 'assistant') {
                    // 场景1: 最后一条是AI回复，重新生成该回复
                    await e.reply('我正在重新思考我的回答...');
                    
                    // 获取AI消息之前的对话
                    const lastAssistantIndex = conversation.length - 1;
                    const truncatedConversation = conversation.slice(0, lastAssistantIndex);
                    
                    // 生成新回复，禁止记录
                    const response = await this.generateReply(truncatedConversation, e, false);
                    
                    if (response === null) {
                        return false;
                    }

                    // 替换原位置的回复
                    await ChatBot.conversationManager.replaceMessage(e, lastAssistantIndex, response);
                } else {
                    // 场景2: 最后一条是用户消息，生成新回复
                    await e.reply('我正在尝试回答您的问题...');
                    
                    // 基于整个历史重新生成
                    const response = await this.generateReply(conversation, e, true);
                    
                    if (response === null) {
                        return false;
                    }
                }
                
                return true;
            } finally {
                // 清除处理中标记
                await ChatBot.redis.del(processingKey);
            }
        } catch (error) {
            console.error('重新生成回复时出错:', error);
            await e.reply('重新生成回复时发生错误，请稍后再试');
            return true;
        }
    }
}
