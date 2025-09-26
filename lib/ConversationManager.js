export class ConversationManager {
    constructor(redis, maxHistoryLength) {
        this.redis = redis;
        this.maxHistoryLength = maxHistoryLength;
    }

    async getConversation(context) {
        const key = this.getConversationKey(context);
        const messages = await this.redis.lrange(key, 0, -1);
        return messages.map(msg => JSON.parse(msg));
    }

    async clearConversation(context) {
        const key = this.getConversationKey(context);
        await this.redis.del(key);
    }

    async saveConversation(context, conversation) {
        if (!Array.isArray(conversation)) {
            console.warn('对话历史不是数组格式，重置为空数组');
            conversation = [];
        }

        const key = this.getConversationKey(context);
        
        // 使用pipeline来确保操作的原子性
        const pipeline = this.redis.pipeline();
        
        // 清空现有列表
        pipeline.del(key);
        
        // 将所有消息添加到列表
        for (const message of conversation) {
            pipeline.rpush(key, JSON.stringify(message));
        }
        
        // 执行pipeline
        await pipeline.exec();
    }

    async appendMessage(context, message) {
        const key = this.getConversationKey(context);
        const conversation = await this.getConversation(context);
        
        // 如果传入的是数组，则批量添加
        if (Array.isArray(message)) {
            conversation.push(...message);
        } else {
            conversation.push(message);
        }
        
        // 处理超出长度的情况
        while (conversation.length > this.maxHistoryLength) {
            conversation.shift();
            
            // 如果删除后第一条变成了tool消息，继续删除
            while (conversation.length > 0 && conversation[0].role === 'tool') {
                conversation.shift();
            }
        }
        
        await this.saveConversation(context, conversation);
    }

    getConversationKey(context) {
        return context.isGroup ? 
            `group:${context.group_id}:conversation` : 
            `private:${context.sender.user_id}:conversation`;
    }

    async replaceMessage(context, index, message) {
        const conversation = await this.getConversation(context);
        
        if (index >= 0 && index < conversation.length) {
            conversation[index] = message;
            await this.saveConversation(context, conversation);
        }
    }
} 