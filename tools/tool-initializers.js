/**
 * 工具初始化器模块
 * 
 * 这个模块负责初始化所有需要回调的工具，保持工具与主程序解耦
 */

import { ReminderTool } from './ReminderTool.js';
import { initializeReminderTool } from './reminder-initializer.js';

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