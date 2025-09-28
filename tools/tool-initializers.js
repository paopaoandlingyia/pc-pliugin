/**
 * 工具初始化器模块
 * 
 * 这个模块负责初始化所有需要回调的工具，保持工具与主程序解耦
 */

import { ReminderTool } from './ReminderTool.js';

// 获取全局 Bot 实例的引用，用于发送消息
const Bot = global.Bot || null;

/**
 * 初始化所有工具
 * @param {Object} chatBot ChatBot实例
 */
export function initializeTools(chatBot) {
    // 初始化提醒工具的回调
    initializeReminderTool(chatBot);
    
    console.log('所有工具初始化完成');
}

/**
 * 初始化提醒工具
 * @param {Object} chatBot ChatBot实例
 */
function initializeReminderTool(chatBot) {
    // 设置Redis实例
    ReminderTool.setRedis(chatBot.constructor.redis);
    
    // 设置生成回复的回调函数
    ReminderTool.setGenerateReplyCallback(async (event) => {
        try {
            // 确保消息内容格式正确
            const reminderContent = event.message && event.message[0] && event.message[0].text ? 
                event.message[0].text : 
                "[提醒] 时间到了";
            
            // 创建一个更完整的事件对象，包含处理消息所需的属性
            const simulatedEvent = {
                post_type: 'message',
                message_type: 'private',
                user_id: event.user_id,
                sender: {
                    user_id: event.user_id,
                    nickname: '提醒用户'
                },
                message: [{
                    type: 'text',
                    text: reminderContent
                }],
                raw_message: reminderContent,
                self_id: '10000', // 机器人自己的ID
                isGroup: false,
                is_reminder: true,
                
                // 实现真正的发送消息功能
                reply: async (content) => {
                    try {
                        // 获取Bot的实例，用于发送消息
                        const userId = event.user_id;
                        
                        // 尝试使用Yunzai-Bot的API发送私聊消息
                        if (Bot && Bot.pickFriend) {
                            const friend = Bot.pickFriend(userId);
                            if (friend && friend.sendMsg) {
                                await friend.sendMsg(content);
                                console.log(`提醒回复已发送给用户 ${userId}`);
                                return;
                            }
                        }
                        
                        // 如果无法通过Bot API发送，记录错误
                        console.error(`无法发送提醒回复到用户 ${userId}`);
                    } catch (error) {
                        console.error('发送提醒回复失败:', error);
                    }
                }
            };
            
            // 直接调用消息处理方法
            console.log('开始处理提醒消息...');
            await chatBot.handleMessage(simulatedEvent);
            console.log('提醒消息已处理完成');
        } catch (error) {
            console.error('处理提醒触发主流程失败:', error);
        }
    });
    
    console.log('提醒工具初始化完成');
} 



