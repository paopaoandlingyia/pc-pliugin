/**
 * ReminderTool 初始化模块
 * 此模块负责设置 ReminderTool 所需的回调函数和Redis连接
 */

import { ReminderTool } from './ReminderTool.js';

// 获取全局 Bot 实例
const Bot = global.Bot || null;

/**
 * 初始化提醒工具
 * @param {Object} chatBot 聊天机器人实例
 */
export function initializeReminderTool(chatBot) {
    if (!chatBot || !chatBot.constructor || chatBot.constructor.name !== 'ChatBot') {
        console.error('初始化提醒工具失败：无效的ChatBot实例');
        return;
    }

    try {
        // 设置Redis实例
        if (chatBot.constructor.redis) {
            ReminderTool.setRedis(chatBot.constructor.redis);
            console.log('提醒工具：Redis实例设置成功');
        } else {
            console.warn('提醒工具：未找到Redis实例，提醒功能将无法正常工作');
        }

        // 设置生成回复回调函数
        const generateReplyCallback = async (event) => {
            try {
                // 如果没有conversationManager，提前返回
                if (!chatBot.constructor.conversationManager) {
                    console.error('提醒工具：未找到conversationManager实例');
                    return;
                }
                
                // 获取会话历史
                const conversation = await chatBot.constructor.conversationManager.getConversation(event);
                
                // 创建一个模拟的事件对象
                const enhancedEvent = {
                    ...event,
                    // 重写reply方法，使其使用我们的sendMessageToUser
                    reply: async (message) => {
                        return await sendMessageToUser(event.user_id, message, event.group_id, event.isGroup);
                    }
                };
                
                // 使用主程序的generateReply方法，它会处理工具调用和消息发送
                await chatBot.generateReply(conversation, enhancedEvent, true);
                
            } catch (error) {
                console.error('提醒工具回调中生成回复失败:', error);
            }
        };

        // 设置回调函数
        ReminderTool.setGenerateReplyCallback(generateReplyCallback);
        console.log('提醒工具：回复生成回调函数设置成功');

    } catch (error) {
        console.error('初始化提醒工具时发生错误:', error);
    }
}

/**
 * 直接发送消息到用户或群组
 * @param {string|number} userId 用户ID
 * @param {string} message 消息内容
 * @param {string|number} groupId 群ID（可选）
 * @param {boolean} isGroup 是否为群消息
 */
async function sendMessageToUser(userId, message, groupId, isGroup) {
    if (!Bot) {
        console.error('提醒工具：Bot实例不可用，无法发送消息');
        return false;
    }

    try {
        if (isGroup && groupId) {
            // 群聊消息
            if (typeof Bot.sendGroupMsg === 'function') {
                await Bot.sendGroupMsg(groupId, message);
                console.log(`提醒工具：已发送群消息到群${groupId}`);
                return true;
            }
        } else if (userId) {
            // 私聊消息
            if (typeof Bot.sendPrivateMsg === 'function') {
                await Bot.sendPrivateMsg(userId, message);
                console.log(`提醒工具：已发送私聊消息到用户${userId}`);
                return true;
            }
        }
        
        console.warn('提醒工具：没有可用的消息发送方法');
        return false;
    } catch (error) {
        console.error('提醒工具：发送消息失败:', error);
        return false;
    }
} 