import { AbstractTool } from './AbstractTool.js';
import fs from 'fs';
import path from 'path';
import cron from 'node-cron';

export class ReminderTool extends AbstractTool {
    name = 'createReminder';
    description = '创建一个定时提醒，在指定时间触发通知。用于设置闹钟、任务提醒或日程安排';
    parameters = {
        type: 'object',
        properties: {
            time: {
                type: 'string',
                description: '提醒的触发时间，使用ISO 8601格式（例如：2023-11-18T09:00:00）或cron表达式'
            },
            content: {
                type: 'string',
                description: '提醒的具体内容，描述需要提醒的事项'
            }
        },
        required: ['time', 'content']
    };

    // 提醒数据存储目录和文件
    static DATA_DIR = './data';
    static REMINDERS_DIR = './data/reminders';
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
                ReminderTool.reminders = JSON.parse(data);
                
                // 过滤掉已过期的提醒
                const now = Date.now();
                ReminderTool.reminders = ReminderTool.reminders.filter(reminder => {
                    // 如果是ISO时间格式
                    if (reminder.time.includes('T')) {
                        const reminderTime = new Date(reminder.time).getTime();
                        return reminderTime > now;
                    }
                    // cron表达式的都保留（周期性任务）
                    return true;
                });
                
                // 保存过滤后的提醒
                ReminderTool.saveReminders();
                
                // 调度所有提醒
                ReminderTool.scheduleAllReminders();
                
                console.log(`已加载 ${ReminderTool.reminders.length} 个提醒任务`);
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
            } else if (job.type === 'cron') {
                job.id.stop();
            }
        }
        
        ReminderTool.jobs.clear();
    }

    /**
     * 将ISO时间字符串转换为系统时区的Date对象
     * @param {string} isoString ISO时间字符串
     * @returns {Date} 转换后的Date对象
     */
    static parseDateTime(isoString) {
        const date = new Date(isoString);
        // 如果时间字符串没有指定时区，假定为本地时区
        if (!isoString.endsWith('Z') && !isoString.includes('+')) {
            return date;
        }
        // 将UTC时间转换为本地时间
        return new Date(date.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }));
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
     * 调度单个提醒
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
            
            if (reminder.time.includes('T')) {
                const reminderDate = ReminderTool.parseDateTime(reminder.time);
                const now = ReminderTool.getCurrentTime();
                
                const delay = reminderDate.getTime() - now.getTime();
                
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
            } 
            // 如果是cron表达式
            else if (cron.validate(reminder.time)) {
                const job = cron.schedule(reminder.time, () => {
                    ReminderTool.triggerReminder(reminder);
                    
                    // 周期性任务保留在列表中
                });
                
                // 保存任务引用以便取消
                ReminderTool.jobs.set(reminderId, {
                    type: 'cron',
                    id: job
                });
                
                console.log(`周期性提醒已调度: "${reminder.content}" - ${reminder.time}`);
            } else {
                console.error(`无效的时间格式: ${reminder.time}`);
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
     * @returns {string} 会话键名
     */
    static getConversationKey(userId) {
        return `private:${userId}:conversation`;
    }

    /**
     * 触发提醒
     * @param {Object} reminder 提醒对象
     */
    static async triggerReminder(reminder) {
        try {
            console.log(`提醒触发: ${reminder.content}`);
            
            // 检查回调函数
            if (!ReminderTool.generateReplyCallback) {
                console.warn('未设置生成回复回调函数，提醒无法处理');
                return;
            }
            
            // 创建提醒消息内容
            const reminderContent = `[提醒] ${reminder.content}`;
            
            // 创建一个简单的模拟消息事件对象
            const simulatedEvent = {
                user_id: reminder.userId,
                sender: {
                    user_id: reminder.userId
                },
                message: [{
                    type: 'text',
                    text: reminderContent
                }]
            };
            
            // 调用回调生成回复
            await ReminderTool.generateReplyCallback(simulatedEvent);
            console.log('提醒已触发处理');
        } catch (error) {
            console.error('处理提醒触发失败:', error);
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
            } else if (job.type === 'cron') {
                job.id.stop();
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
            
            if (time.includes('T')) {
                const date = ReminderTool.parseDateTime(time);
                isValidTime = !isNaN(date.getTime());
                
                if (isValidTime && date.getTime() <= ReminderTool.getCurrentTime().getTime()) {
                    throw new Error('提醒时间必须是未来时间');
                }
            } else {
                isValidTime = cron.validate(time);
            }
            
            if (!isValidTime) {
                throw new Error('无效的时间格式。请使用ISO 8601格式(如2023-11-18T09:00:00)或有效的cron表达式');
            }
            
            // 创建提醒对象，只保存必要的信息
            const reminder = {
                id: `reminder_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
                time: time,
                content: content,
                userId: e.user_id || (e.sender && e.sender.user_id),
                created: new Date().toISOString(),
                recurring: !time.includes('T') // 使用cron表达式的视为重复性任务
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
            let readableTime;
            if (time.includes('T')) {
                const date = ReminderTool.parseDateTime(time);
                readableTime = ReminderTool.formatDateTime(date);
            } else {
                readableTime = `按计划 (${time})`;
            }
            
            // 返回工具执行结果
            return `提醒已设置：将在${readableTime}提醒您"${content}"`;
        } catch (error) {
            throw new Error(`创建提醒失败: ${error.message}`);
        }
    }
}