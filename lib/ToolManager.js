import fs from 'fs';
import path from 'path';
import { KeyManager } from './KeyManager.js';

export class ToolManager {
    static instance = null;
    static isInitialized = false;
    static isLoading = false;

    constructor() {
        if (ToolManager.instance) {
            return ToolManager.instance;
        }
        this.tools = new Map();
        this.toolCallCounter = 0;
        ToolManager.instance = this;
    }

    static getInstance() {
        if (!ToolManager.instance) {
            new ToolManager();
        }
        return ToolManager.instance;
    }

    static clearInstance() {
        ToolManager.instance = null;
        ToolManager.isInitialized = false;
        ToolManager.isLoading = false;
    }

    generateToolCallId() {
        this.toolCallCounter++;
        return `call_${Date.now()}_${this.toolCallCounter}`;
    }

    async loadTools(toolsDir) {
        if (ToolManager.isInitialized) {
            return;
        }

        if (ToolManager.isLoading) {
            return;
        }

        try {
            ToolManager.isLoading = true;

            if (!fs.existsSync(toolsDir)) {
                console.warn(`工具目录不存在: ${toolsDir}`);
                return;
            }

            const files = await fs.promises.readdir(toolsDir);
            let loadedTools = 0;

            this.tools.clear();

            for (const file of files) {
                if (file.endsWith('Tool.js') && file !== 'AbstractTool.js') {
                    try {
                        const toolPath = path.join(toolsDir, file);
                        // Node.js v14+ 支持 'file://' URL 导入
                        const fileUrl = `file://${path.resolve(toolPath).replace(/\\/g, '/')}`;

                        const toolModule = await import(fileUrl);

                        // 尝试找到导出的类（更健壮的方式）
                        const exportedClass = Object.values(toolModule).find(
                            exp => typeof exp === 'function' && exp.prototype instanceof Object && exp.prototype.constructor.name && exp.prototype.constructor.name !== 'Object'
                        );

                        if (!exportedClass) {
                            console.error(`工具类未找到: ${file}`);
                            continue;
                        }

                        const tool = new exportedClass();

                        if (!this.validateTool(tool, file)) {
                            continue;
                        }

                        this.registerTool(tool.name, tool);
                        loadedTools++;
                    } catch (error) {
                        console.error(`加载工具失败 ${file}:`, error);
                    }
                }
            }

            if (loadedTools > 0) {
                ToolManager.isInitialized = true;
            }
        } catch (error) {
            console.error('加载工具目录失败:', error);
        } finally {
            ToolManager.isLoading = false;
        }
    }

    validateTool(tool, fileName) {
        if (!tool.name || typeof tool.name !== 'string') {
            console.error(`工具 ${fileName} 缺少有效的name属性`);
            return false;
        }

        if (!tool.description || typeof tool.description !== 'string') {
            console.error(`工具 ${fileName} 缺少有效的description属性`);
            return false;
        }

        if (!tool.parameters || typeof tool.parameters !== 'object') {
            console.error(`工具 ${fileName} 缺少有效的parameters属性`);
            return false;
        }

        if (typeof tool.func !== 'function') {
            console.error(`工具 ${fileName} 缺少有效的func方法`);
            return false;
        }

        if (this.tools.has(tool.name)) {
            console.error(`工具名称冲突: ${tool.name} (${fileName})`);
            return false;
        }

        return true;
    }

    registerTool(name, tool) {
        this.tools.set(name, tool);
    }

    async getAvailableTools() {
        const tools = Array.from(this.tools.values());
        const schemas = await Promise.all(
            tools.map(async tool => tool.getSchema())
        );
        return schemas.filter(schema => schema != null);
    }

    async executeTool(toolCall, e) {
        const { name, arguments: args } = toolCall.function;
        // 确保即使解析或执行失败，也有一个唯一的ID
        const toolCallId = (!toolCall.id || toolCall.id.trim() === '') ? this.generateToolCallId() : toolCall.id;
        let parsedArgs;

        try {
            // *** 修改点：使用标准的 JSON.parse ***
            parsedArgs = JSON.parse(args);
        } catch (parseError) {
            // 捕获 JSON 解析错误
            console.error(`工具 '${name}' 参数解析失败 (ToolCall ID: ${toolCallId}):`, parseError);
            console.error(`原始参数字符串:`, args);
            // 返回解析错误信息
            return {
                role: 'tool',
                tool_call_id: toolCallId,
                name: name,
                content: `工具执行失败：无法解析参数。错误: ${parseError.message}. 请确保参数是严格有效的JSON格式。` // 提示需要严格的JSON格式
            };
        }

        const tool = this.tools.get(name);
        if (!tool) {
            // 如果工具未找到，也返回错误
            console.error(`未知工具: ${name} (ToolCall ID: ${toolCallId})`);
            return {
                role: 'tool',
                tool_call_id: toolCallId,
                name: name,
                content: `工具执行失败：未找到名为 '${name}' 的工具。`
            };
        }

        try {
            // 注意：toolCallId 在解析参数前或解析失败时已生成
            const result = await tool.execute(parsedArgs, e, toolCallId);

            // 确保返回的 content 是字符串
            let contentResult = '';
            if (typeof result === 'string') {
                contentResult = result;
            } else if (result && typeof result.content === 'string') {
                contentResult = result.content;
            } else if (result !== null && result !== undefined) {
                // 如果不是字符串也不是包含 content 属性的对象，尝试序列化
                 try {
                    contentResult = JSON.stringify(result);
                 } catch (stringifyError) {
                    console.error(`工具 '${name}' 返回结果序列化失败 (ToolCall ID: ${toolCallId}):`, stringifyError);
                    contentResult = `[无法序列化的结果]`;
                 }
            } else {
                contentResult = '[工具未返回有效内容]'; // 处理 null 或 undefined 的情况
            }

            return {
                role: 'tool',
                tool_call_id: toolCallId,
                name: name,
                content: contentResult
            };
        } catch (error) {
            // 注意：toolCallId 在执行前已确定
            console.error(`工具 '${name}' 执行失败 (ToolCall ID: ${toolCallId}):`, error);
            return {
                role: 'tool',
                tool_call_id: toolCallId, // 使用之前确定的 ID
                name: name,
                content: `工具执行失败: ${error.message}`
            };
        }
    }

    async isToolsEnabled(e, redis) {
        const key = KeyManager.getToolsEnabledKey(e);
        const enabled = await redis.get(key);
        return enabled === 'true';
    }
}
