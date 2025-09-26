import { AbstractTool } from './AbstractTool.js';
import fs from 'fs';
import path from 'path';

export class ReminderTool extends AbstractTool {
    name = 'createReminder';
    description = '创建一个定时提醒，在指定时间触发通知。用于设置闹钟、任务提醒或日程安排';
    parameters = {
        type: 'object',
        properties: {
            time: {
                type: 'string',
                description: '提醒的触发时间，必须使用 ISO 8601 格式（例如：2023-11-18T09:00:00）。仅支持单次提醒。'
            },
            content: {
                type: 'string',
                description: '提醒的具体内容，描述需要提醒的事项'
            }
        },
        required: ['time', 'content']
    };

    // 提醒数据存储目录和文件
    static DATA_DIR = './plugins/PC-plugin/data';
    static REMINDERS_DIR = './plugins/PC-plugin/data/reminders';
    static REMINDERS_FILE = 'reminders.json';
    
    // 内存中的提醒列表
    static reminders = [];
    
    // 活动的定时任务
    static jobs = new Map();
    
    // 提醒触发时的回调函数 - 用于生成回复
    static generateReplyCallback = null;
    
    // Redis实例 - 用于存储会话
    static redis = null;
    
    // 初始化标志
    static initialized = false;

    constructor() {
        super();
        this.func = this.createReminder.bind(this);
        
        // 如果尚未初始化，则初始化工具
        if (!ReminderTool.initialized) {
            ReminderTool.initialize();
        }
    }

    /**
     * 设置提醒生成回复的回调函数
     * @param {Function} callback 回调函数，用于生成模型回复
     */
    static setGenerateReplyCallback(callback) {
        if (typeof callback !== 'function') {
            throw new Error('回调必须是一个函数');
        }
        ReminderTool.generateReplyCallback = callback;
        console.log('提醒工具回复生成回调已设置');
    }
    
    /**
     * 设置Redis实例
     * @param {Object} redis Redis实例
     */
    static setRedis(redis) {
        ReminderTool.redis = redis;
        console.log('提醒工具Redis实例已设置');
    }

    /**
     * 初始化提醒工具
     */
    static initialize() {
        // 确保数据目录存在
        if (!fs.existsSync(ReminderTool.DATA_DIR)) {
            fs.mkdirSync(ReminderTool.DATA_DIR, { recursive: true });
        }
        
        // 确保提醒目录存在
        if (!fs.existsSync(ReminderTool.REMINDERS_DIR)) {
            fs.mkdirSync(ReminderTool.REMINDERS_DIR, { recursive: true });
        }
        
        // 加载提醒数据
        ReminderTool.loadReminders();
        
        ReminderTool.initialized = true;
        console.log('提醒工具已初始化');
    }

    /**
     * 加载提醒数据
     */
    static loadReminders() {
        const filePath = path.join(ReminderTool.REMINDERS_DIR, ReminderTool.REMINDERS_FILE);
        
        try {
            // 如果文件存在，加载数据
            if (fs.existsSync(filePath)) {
                const data = fs.readFileSync(filePath, 'utf8');
                let list = [];
                try {
                    list = JSON.parse(data);
                } catch {
                    list = [];
                }
                // 过滤：仅保留未来的单次 ISO 时间提醒
                const now = Date.now();
                const filtered = list.filter(reminder => {
                    if (!reminder || typeof reminder.time !== 'string') return false;
                    if (!reminder.time.includes('T')) {
                        // 不再支持 cron/周期任务
                        return false;
                    }
                    const t = new Date(reminder.time).getTime();
                    return !isNaN(t) && t > now;
                });

                ReminderTool.reminders = filtered;
                
                // 保存过滤后的提醒
                ReminderTool.saveReminders();
                
                // 调度所有提醒
                ReminderTool.scheduleAllReminders();
                
                console.log(`已加载 ${ReminderTool.reminders.length} 个提醒任务（已移除过期或非ISO单次提醒）`);
            } else {
                // 创建空文件
                fs.writeFileSync(filePath, JSON.stringify([], null, 2), 'utf8');
                console.log('已创建新的提醒数据文件');
            }
        } catch (error) {
            console.error('加载提醒数据失败:', error);
            
            // 确保reminders是一个数组
            ReminderTool.reminders = [];
            
            // 尝试创建新文件
            try {
                fs.writeFileSync(filePath, JSON.stringify([], null, 2), 'utf8');
                console.log('已创建新的提醒数据文件');
            } catch (writeError) {
                console.error('创建提醒数据文件失败:', writeError);
            }
        }
    }

    /**
     * 保存提醒数据到文件
     */
    static saveReminders() {
        const filePath = path.join(ReminderTool.REMINDERS_DIR, ReminderTool.REMINDERS_FILE);
        
        try {
            fs.writeFileSync(filePath, JSON.stringify(ReminderTool.reminders, null, 2), 'utf8');
        } catch (error) {
            console.error('保存提醒数据失败:', error);
        }
    }

    /**
     * 调度所有提醒
     */
    static scheduleAllReminders() {
        // 先清除所有现有任务
        ReminderTool.clearAllJobs();
        
        // 重新调度所有提醒
        for (const reminder of ReminderTool.reminders) {
            ReminderTool.scheduleReminder(reminder);
        }
    }

    /**
     * 清除所有定时任务
     */
    static clearAllJobs() {
        for (const [id, job] of ReminderTool.jobs.entries()) {
            if (job.type === 'timeout') {
                clearTimeout(job.id);
            }
        }
        
        ReminderTool.jobs.clear();
    }

    /**
     * 将ISO时间字符串转换为Date对象
     * @param {string} isoString ISO时间字符串
     * @returns {Date} 转换后的Date对象
     */
    static parseDateTime(isoString) {
        // 无论是否带时区，均交给原生 Date 解析：
        // - 带 Z 或 + 时，按给定时区解析
        // - 不带时区时，按本地时区解析
        return new Date(isoString);
    }

    /**
     * 获取当前系统时间
     * @returns {Date} 当前系统时间
     */
    static getCurrentTime() {
        return new Date();
    }

    /**
     * 格式化时间为人类可读格式
     * @param {Date} date 日期对象
     * @returns {string} 格式化后的时间字符串
     */
    static formatDateTime(date) {
        return date.toLocaleString('zh-CN', {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
            timeZone: 'Asia/Shanghai'
        });
    }

    /**
     * 调度单个提醒（仅支持单次 ISO 时间）
     * @param {Object} reminder 提醒对象
     * @returns {string|null} 提醒ID或null（如果调度失败）
     */
    static scheduleReminder(reminder) {
        if (!reminder || !reminder.time || !reminder.content) {
            console.error('无效的提醒数据:', reminder);
            return null;
        }
        
        try {
            const reminderId = reminder.id || `reminder_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
            reminder.id = reminderId;
            
            // 仅支持 ISO 单次提醒
            if (reminder.time.includes('T')) {
                const reminderDate = ReminderTool.parseDateTime(reminder.time);
                const now = ReminderTool.getCurrentTime();
                
                const delay = reminderDate.getTime() - now.getTime();
                
                if (isNaN(reminderDate.getTime())) {
                    console.error(`无效的时间格式（无法解析）: ${reminder.time}`);
                    return null;
                }

                if (delay <= 0) {
                    console.warn(`提醒时间已过期: ${reminder.time}`);
                    return null;
                }
                
                const timeoutId = setTimeout(() => {
                    ReminderTool.triggerReminder(reminder);
                    ReminderTool.removeReminder(reminderId);
                }, delay);
                
                ReminderTool.jobs.set(reminderId, { 
                    type: 'timeout',
                    id: timeoutId 
                });
                
                console.log(`单次提醒已调度: "${reminder.content}" - ${ReminderTool.formatDateTime(reminderDate)}`);
            } else {
                console.error(`调度失败：不支持周期性/cron 表达式，请使用 ISO 8601 单次时间: ${reminder.time}`);
                return null;
            }
            
            return reminderId;
        } catch (error) {
            console.error('调度提醒失败:', error);
            return null;
        }
    }

    /**
     * 获取会话键名
     * @param {string} userId 用户ID
     * @param {string} groupId 群ID（可选）
     * @returns {string} 会话键名
     */
    static getConversationKey(userId, groupId) {
        return groupId ? `group:${groupId}:conversation` : `private:${userId}:conversation`;
    }

    /**
     * 触发提醒 - 直接将提醒添加到Redis对话历史
     * @param {Object} reminder 提醒对象
     */
    static async triggerReminder(reminder) {
        try {
            console.log(`提醒触发: ${reminder.content}`);
            
            // 检查Redis连接和回调函数
            if (!ReminderTool.redis) {
                console.error('Redis未设置，无法添加提醒消息到对话历史');
                return;
            }
            
            // 获取会话键名，考虑群聊场景
            const conversationKey = ReminderTool.getConversationKey(reminder.userId, reminder.groupId);
            
            // 创建用户角色的提醒消息，使用更明显的标记
            const reminderMessage = {
                role: 'user',
                content: `[提醒] ${reminder.content}`
            };
            
            // 将消息添加到Redis
            await ReminderTool.redis.rpush(conversationKey, JSON.stringify(reminderMessage));
            console.log(`提醒消息已添加到对话历史: ${conversationKey}`);
            
            // 如果设置了回调函数，触发生成回复，否则使用默认回调
            if (ReminderTool.generateReplyCallback) {
                // 创建一个模拟的消息事件对象，包含必要的用户信息
                const simulatedEvent = {
                    user_id: reminder.userId,
                    sender: {
                        user_id: reminder.userId
                    },
                    source: 'reminder_trigger',
                    // 添加群聊信息
                    isGroup: !!reminder.groupId,
                    group_id: reminder.groupId,
                    // 附加提醒对象，使回调函数能够访问提醒内容
                    reminder: reminder
                };
                
                // 调用回调生成回复
                await ReminderTool.generateReplyCallback(simulatedEvent);
                console.log('提醒回复已生成');
            } else {
                // 使用默认回调逻辑
                await ReminderTool.defaultGenerateReply(reminder, conversationKey);
            }
        } catch (error) {
            console.error('触发提醒失败:', error);
        }
    }

    /**
     * 默认的回复生成逻辑
     * @param {Object} reminder 提醒对象
     * @param {string} conversationKey 会话键名
     */
    static async defaultGenerateReply(reminder, conversationKey) {
        if (!ReminderTool.redis) return;
        
        try {
            console.log('使用默认回复生成逻辑');
            
            // 创建一个简单的助手回复
            const assistantReply = {
                role: 'assistant',
                content: `我已收到您的提醒：${reminder.content}\n需要我为您做些什么吗？`
            };
            
            // 将回复添加到Redis
            await ReminderTool.redis.rpush(conversationKey, JSON.stringify(assistantReply));
            console.log('默认提醒回复已添加到对话历史');
            
            // 这里可以添加通知用户的逻辑，如发送推送通知等
            await ReminderTool.sendNotification(reminder);
        } catch (error) {
            console.error('生成默认回复失败:', error);
        }
    }

    /**
     * 从列表中移除提醒
     * @param {string} reminderId 提醒ID
     */
    static removeReminder(reminderId) {
        // 从活动任务中移除
        if (ReminderTool.jobs.has(reminderId)) {
            const job = ReminderTool.jobs.get(reminderId);
            
            if (job.type === 'timeout') {
                clearTimeout(job.id);
            }
            
            ReminderTool.jobs.delete(reminderId);
        }
        
        // 从列表中移除
        const index = ReminderTool.reminders.findIndex(r => r.id === reminderId);
        if (index !== -1) {
            ReminderTool.reminders.splice(index, 1);
            ReminderTool.saveReminders();
            console.log(`提醒已移除: ${reminderId}`);
        }
    }

    /**
     * 创建提醒的工具方法（由模型调用）
     * @param {Object} params 参数对象
     * @param {Object} e 事件对象
     * @returns {string} 执行结果
     */
    async createReminder(params, e) {
        try {
            const { time, content } = params;
            
            let isValidTime = false;
            
            if (typeof time === 'string' && time.includes('T')) {
                const date = ReminderTool.parseDateTime(time);
                isValidTime = !isNaN(date.getTime());
                
                if (isValidTime && date.getTime() <= ReminderTool.getCurrentTime().getTime()) {
                    throw new Error('提醒时间必须是未来时间');
                }
            } else {
                // 禁止 cron/周期表达式
                isValidTime = false;
            }
            
            if (!isValidTime) {
                throw new Error('无效的时间格式。请仅使用 ISO 8601 格式（如 2023-11-18T09:00:00），不支持 cron/周期性表达式');
            }
            
            // 创建提醒对象，添加群聊信息
            const reminder = {
                id: `reminder_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
                time: time,
                content: content,
                userId: e?.user_id || (e?.sender && e.sender.user_id),
                // 记录群聊信息
                groupId: e?.isGroup ? e.group_id : null,
                created: new Date().toISOString(),
                recurring: false // 强制单次提醒
            };
            
            // 调度提醒
            const reminderId = ReminderTool.scheduleReminder(reminder);
            
            if (!reminderId) {
                throw new Error('调度提醒失败');
            }
            
            // 保存到提醒列表
            ReminderTool.reminders.push(reminder);
            ReminderTool.saveReminders();
            
            // 计算人类可读的提醒时间
            const date = ReminderTool.parseDateTime(time);
            const readableTime = ReminderTool.formatDateTime(date);
            
            // 返回工具执行结果
            return `提醒已设置：将在 ${readableTime} 提醒您 "${content}"`;
        } catch (error) {
            throw new Error(`创建提醒失败: ${error.message}`);
        }
    }

    /**
     * 向用户发送提醒通知
     * @param {Object} reminder 提醒对象
     */
    static async sendNotification(reminder) {
        try {
            // 获取全局Bot实例（如果存在）
            const Bot = global.Bot || null;
            
            if (!Bot) {
                // 如果全局Bot对象不可用，记录日志并退出
                console.log('提醒工具：未找到全局Bot对象，无法发送通知');
                return;
            }
            
            // 如果userId是数字类型（QQ号），尝试发送私聊消息
            const userId = reminder.userId;
            if (!userId) {
                console.warn('提醒工具：用户ID为空，无法发送通知');
                return;
            }
            
            const message = `[定时提醒] ${reminder.content}`;
            console.log(`提醒工具：尝试向用户 ${userId} 发送通知: ${message}`);
            
            // 尝试使用不同的方法发送消息
            let sent = false;
            
            // 方法1: 使用Bot.pickUser
            if (typeof Bot.pickUser === 'function') {
                try {
                    const user = Bot.pickUser(userId);
                    if (user && typeof user.sendMsg === 'function') {
                        await user.sendMsg(message);
                        console.log(`提醒工具：通过Bot.pickUser发送通知成功`);
                        sent = true;
                    }
                } catch (error) {
                    console.error('提醒工具：通过Bot.pickUser发送通知失败:', error);
                }
            }
            
            // 方法2: 使用Bot.sendPrivateMsg
            if (!sent && typeof Bot.sendPrivateMsg === 'function') {
                try {
                    await Bot.sendPrivateMsg(userId, message);
                    console.log(`提醒工具：通过Bot.sendPrivateMsg发送通知成功`);
                    sent = true;
                } catch (error) {
                    console.error('提醒工具：通过Bot.sendPrivateMsg发送通知失败:', error);
                }
            }
            
            if (!sent) {
                console.warn(`提醒工具：未能发送通知消息，请确保正确设置回调函数`);
            }
        } catch (error) {
            console.error('发送提醒通知失败:', error);
        }
    }
}
