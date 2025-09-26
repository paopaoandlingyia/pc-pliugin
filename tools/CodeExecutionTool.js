import { AbstractTool } from './AbstractTool.js';
import { exec } from 'child_process';
import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import util from 'util';
import net from 'net';

// Promisify exec
const execPromise = util.promisify(exec);

export class CodeExecutionTool extends AbstractTool {
  name = 'code_execution';
  description = '在一个受控环境中执行代码片段。对于执行计算、数据处理、测试算法、运行小型脚本或与允许的网络资源交互非常有用。支持 JavaScript、Node.js 和 Python。';

  parameters = {
    type: 'object',
    properties: {
      code: {
        type: 'string',
        description: 'Code to execute in the sandbox.' 
      },
      language: {
        type: 'string',
        description: '编程语言，支持：javascript、nodejs、python'
      },
      allowNetwork: {
        type: 'boolean',
        description: '是否允许网络访问，默认为false'
      },
      timeout: {
        type: 'number',
        description: '最大执行时间（毫秒），范围1000-10000，默认5000'
      }
    },
    required: ['code', 'language']
  };

  constructor() {
    super();
    // 设置临时目录
    this.tempDir = path.join(process.cwd(), 'plugins', 'PC-plugin', 'sandbox_temp');
    this.ensureTempDir();
    
    // 初始化日志数组
    this.logs = [];
    this.errors = [];
  }

  async ensureTempDir() {
    try {
      await fs.mkdir(this.tempDir, { recursive: true });
    } catch (error) {
      console.error('创建沙盒临时目录失败:', error);
    }
  }

  // 生成唯一的临时文件名
  generateTempFilename(language) {
    const hash = crypto.randomBytes(8).toString('hex');
    const extensions = {
      python: '.py',
      nodejs: '.js',
      javascript: '.js'
    };
    
    return path.join(this.tempDir, `sandbox_${hash}${extensions[language] || '.js'}`);
  }

  // 检测代码中是否包含网络访问尝试
  detectNetworkAccess(code, language) {
    // 基于语言的网络访问模式匹配
    const networkPatterns = {
      javascript: [
        /fetch\s*\(/i,
        /\.open\s*\(\s*(['"`])GET|POST|PUT|DELETE/i,
        /new\s+XMLHttpRequest/i,
        /\$\.ajax/i,
        /axios/i,
        /http\.request/i,
        /https\.request/i,
        /require\s*\(\s*(['"`])http|https|net|dns|request/i,
        /import\s+.*\s+from\s+(['"`])http|https|net|dns|request/i
      ],
      nodejs: [
        /require\s*\(\s*(['"`])http|https|net|dns|request|axios|got|superagent/i,
        /import\s+.*\s+from\s+(['"`])http|https|net|dns|request|axios|got|superagent/i,
        /http\.request/i,
        /https\.request/i,
        /net\.connect/i,
        /net\.createConnection/i,
        /fetch\s*\(/i,
        /new\s+URL/i
      ],
      python: [
        /import\s+(?:requests|urllib|http|socket|ftplib|smtplib)/i,
        /from\s+(?:requests|urllib|http|socket|ftplib|smtplib)/i,
        /urlopen\s*\(/i,
        /Request\s*\(/i,
        /socket\s*\.\s*socket\s*\(/i,
        /connect\s*\(\s*\(\s*['"`][^'"`]+['"`]\s*,\s*\d+/i
      ]
    };

    // 获取当前语言的网络访问模式
    const patterns = networkPatterns[language] || networkPatterns.javascript;
    
    // 检查代码是否匹配任何网络访问模式
    return patterns.some(pattern => pattern.test(code));
  }

  // 为JavaScript创建网络访问控制器
  createNetworkController(allowNetwork) {
    if (allowNetwork) {
      // 允许网络访问，但记录所有请求
      return `
        const originalFetch = global.fetch;
        const originalRequire = module.require;
        
        // 包装fetch以记录请求
        global.fetch = async function(url, options) {
          console.log(\`[网络请求] fetch: \${url}\`);
          return originalFetch(url, options);
        };
        
        // 包装require以记录网络模块的加载
        module.require = function(id) {
          if (['http', 'https', 'net', 'dns'].includes(id)) {
            console.log(\`[网络模块] 加载: \${id}\`);
          }
          return originalRequire(id);
        };
      `;
    } else {
      // 禁止网络访问
      return `
        // 禁用所有网络功能
        global.fetch = function() { 
          throw new Error('网络访问已禁用');
        };
        
        const blockedModules = ['http', 'https', 'net', 'dns', 'request', 'axios', 'got', 'superagent'];
        const originalRequire = module.require;
        
        module.require = function(id) {
          // 检查是否为被禁止的网络模块
          if (blockedModules.some(m => id === m || id.startsWith(m + '/'))) {
            throw new Error(\`网络访问已禁用，模块 "\${id}" 无法加载\`);
          }
          return originalRequire(id);
        };
      `;
    }
  }

  // 为Python创建网络访问控制器
  async createPythonNetworkWrapper(code, allowNetwork, tempFile) {
    const wrapperCode = allowNetwork 
      ? `
import sys
import os

# 记录网络访问
original_import = __builtins__.__import__
imported_modules = set()

def import_wrapper(name, *args, **kwargs):
    if name in ['requests', 'urllib', 'http', 'socket', 'ftplib', 'smtplib'] and name not in imported_modules:
        print(f"[网络模块] 加载: {name}")
        imported_modules.add(name)
    return original_import(name, *args, **kwargs)

__builtins__.__import__ = import_wrapper

# 执行用户代码
${code}
`
      : `
import sys
import os

# 禁止网络访问
blocked_modules = ['requests', 'urllib', 'http', 'socket', 'ftplib', 'smtplib']
original_import = __builtins__.__import__

def import_wrapper(name, *args, **kwargs):
    if name in blocked_modules or any(name.startswith(f"{m}.") for m in blocked_modules):
        raise ImportError(f"网络访问已禁用，模块 '{name}' 无法加载")
    return original_import(name, *args, **kwargs)

__builtins__.__import__ = import_wrapper

# 执行用户代码
${code}
`;

    // 写入包装后的代码
    await fs.writeFile(tempFile, wrapperCode);
    return tempFile;
  }

  async executeJavaScript(code, timeout, allowNetwork) {
    // 使用Node.js执行，但禁用网络模块
    const tempFile = this.generateTempFilename('javascript');
    
    // 添加网络控制代码
    const networkController = this.createNetworkController(allowNetwork);
    
    // 创建完整的执行文件
    const fullCode = `
      const util = require('util');

      // 捕获控制台输出
      const logs = [];
      const errors = [];
      
      // 替换控制台方法
      const originalConsole = console;
      console = {
        log: (...args) => {
          logs.push(util.format(...args));
          originalConsole.log(...args);
        },
        error: (...args) => {
          errors.push(util.format(...args));
          originalConsole.error(...args);
        },
        warn: (...args) => {
          logs.push(util.format(...args));
          originalConsole.warn(...args);
        },
        info: (...args) => {
          logs.push(util.format(...args));
          originalConsole.info(...args);
        }
      };
      
      ${networkController}
      
      // 记录执行时间
      const startTime = Date.now();
      
      try {
        // 执行用户代码
        const result = (async () => {
          ${code}
        })();
        
        // 处理异步结果
        Promise.resolve(result).then(value => {
          const executionTime = Date.now() - startTime;
          
          // 输出结果
          originalConsole.log(JSON.stringify({
            result: util.inspect(value, { depth: 2 }),
            logs: logs,
            errors: errors,
            executionTime: executionTime
          }));
          
          // 正常退出
          process.exit(0); 
        }).catch(err => { // 注意: 这个 catch 是 Promise.resolve(result) 的
          errors.push(err.message);
          
          // 输出错误结果
          originalConsole.log(JSON.stringify({
            result: null,
            logs: logs,
            errors: errors,
            executionTime: Date.now() - startTime
          }));
          
          // 错误退出
          process.exit(1);
        });
      } catch (err) { // 注意: 这个 catch 是同步执行用户代码的
        errors.push(err.message);
        
        // 输出同步错误
        originalConsole.log(JSON.stringify({
          result: null,
          logs: logs,
          errors: errors,
          executionTime: Date.now() - startTime
        }));
        
        // 错误退出
        process.exit(1);
      }
    `; // End of fullCode template literal
    
    try {
      // 写入临时文件
      await fs.writeFile(tempFile, fullCode);
      
      // 执行JavaScript代码
      const { stdout, stderr } = await execPromise(`node "${tempFile}"`, {
        timeout,
        maxBuffer: 1024 * 1024, // 1MB输出限制
        encoding: 'utf8' // 明确期望 utf8 输出
      });
      
      // 尝试解析执行结果
      try {
        const output = JSON.parse(stdout.trim());
        return {
          result: output.result,
          logs: output.logs || [],
          errors: output.errors || [],
          executionTime: output.executionTime || 0
        };
      } catch (e) {
        // 如果无法解析JSON，返回原始输出
        return {
          result: stdout.trim(),
          logs: [],
          errors: stderr ? [stderr.trim()] : [],
          executionTime: 0
        };
      }
    } catch (error) {
      // 处理执行错误
      return {
        result: null,
        logs: [],
        errors: [error.message],
        executionTime: 0
      };
    } finally {
      // 清理临时文件
      try {
        await fs.unlink(tempFile);
      } catch (err) {
        console.error('删除临时文件失败:', err);
      }
    }
  }

  async executePython(code, timeout, allowNetwork) {
    const tempFile = this.generateTempFilename('python');
    
    try {
      // 创建带有网络控制的Python包装代码
      await this.createPythonNetworkWrapper(code, allowNetwork, tempFile);
      
      // 执行Python代码，添加超时控制
      const { stdout, stderr } = await execPromise(`python "${tempFile}"`, {
        timeout,
        maxBuffer: 1024 * 1024, // 1MB输出限制
        encoding: 'utf8', // 明确期望 utf8 输出
        env: {
          ...process.env, // 继承当前环境变量
          PYTHONIOENCODING: 'utf-8' // 强制 Python 使用 UTF-8
        }
      });
      
      return {
        result: stdout.trim(),
        logs: [],
        errors: stderr ? [stderr.trim()] : [],
        executionTime: 0
      };
    } catch (error) {
      return {
        result: null,
        logs: [],
        errors: [error.message],
        executionTime: 0
      };
    } finally {
      // 清理临时文件
      try {
        await fs.unlink(tempFile);
      } catch (err) {
        console.error('删除临时文件失败:', err);
      }
    }
  }

  formatOutput(execution, language, hasNetworkAccess, allowNetwork) {
    const { result, logs, errors, executionTime } = execution;
    
    // 语言特定的格式化信息
    const langInfo = {
      javascript: { name: 'JavaScript', codeBlock: 'js' },
      nodejs: { name: 'Node.js', codeBlock: 'js' },
      python: { name: 'Python', codeBlock: 'python' }
    };
    
    const langData = langInfo[language] || { name: language, codeBlock: 'plaintext' };
    
    // 构建输出
    const output = [];
    
    // 添加语言和网络访问信息
    output.push(`## ${langData.name} 执行结果`);
    
    if (hasNetworkAccess) {
      output.push(`\n> ⚠️ 检测到网络访问代码，网络访问${allowNetwork ? '已允许' : '已禁止'}`);
    }
    
    // 添加执行结果
    if (result !== null) {
      output.push('');
      output.push('```' + langData.codeBlock);
      output.push(result);
      output.push('```');
    }
    
    // 添加执行时间
    if (executionTime > 0) {
      output.push(`\n执行时间: ${executionTime}ms`);
    }
    
    // 添加日志输出
    if (logs && logs.length > 0) {
      output.push('\n### 控制台输出:');
      output.push('```' + langData.codeBlock);
      output.push(...logs.slice(0, 30));
      if (logs.length > 30) {
        output.push(`// ...已省略 ${logs.length - 30} 行输出`);
      }
      output.push('```');
    }
    
    // 添加错误信息
    if (errors && errors.length > 0) {
      output.push('\n### 错误:');
      output.push('```' + langData.codeBlock);
      output.push(...errors.slice(0, 15));
      if (errors.length > 15) {
        output.push(`// ...已省略 ${errors.length - 15} 行错误`);
      }
      output.push('```');
    }
    
    return output.join('\n');
  }

  func = async function (opts, e) {

    const { code, language, allowNetwork = false, timeout = 5000 } = opts;

    // 验证 code 是否存在且为字符串
    if (typeof code !== 'string') {
        const errorMsg = '工具执行失败：缺少有效的 "code" 参数或参数类型不正确。';
        try {
            await e.reply(errorMsg);
        } catch (replyError) {
            console.error('回复错误信息失败:', replyError);
        }
        return errorMsg;
    }

    // 验证超时设置
    const safeTimeout = Math.min(Math.max(parseInt(timeout) || 5000, 1000), 10000);
    
    // 验证语言支持
    const supportedLanguages = ['javascript', 'nodejs', 'python'];
    if (!supportedLanguages.includes(language)) {
      return `不支持的语言: ${language}。支持的语言有: ${supportedLanguages.join(', ')}`;
    }
    
    // 检测代码中的网络访问尝试
    const hasNetworkAccess = this.detectNetworkAccess(code, language);
    
    // 构造执行信息消息
    const executionInfo = [
      `沙盒执行参数:\n- 语言: ${language}\n- 网络访问: ${allowNetwork ? '允许' : '禁止'}\n- 超时: ${safeTimeout}ms`,
      `输入代码:\n\`\`\`${language}\n${code}\n\`\`\``
    ];

    // 发送执行信息
    if (global.Bot && global.Bot.makeForwardMsg) {
      try {
        const botInfo = {
          user_id: String(e.self_id || '80000000'),
          nickname: e.bot?.nickname || '机器人'
        };

        const forwardMessages = executionInfo.map(msgContent => ({
          user_id: botInfo.user_id,
          nickname: botInfo.nickname,
          message: msgContent
        }));

        const forwardMsg = await global.Bot.makeForwardMsg(forwardMessages);
        await e.reply(forwardMsg);
      } catch (forwardError) {
        console.error('发送执行信息转发消息失败:', forwardError);
      }
    }
    
    // 根据语言执行代码
    let execution;
    try {
      switch (language) {
        case 'javascript':
        case 'nodejs':
          execution = await this.executeJavaScript(code, safeTimeout, allowNetwork);
          break;
        case 'python':
          execution = await this.executePython(code, safeTimeout, allowNetwork);
          break;
      }

      // 格式化输出字符串
      const resultString = this.formatOutput(execution, language, hasNetworkAccess, allowNetwork);

      // 发送执行结果
      if (global.Bot && global.Bot.makeForwardMsg) {
        try {
          const botInfo = {
            user_id: String(e.self_id || '80000000'),
            nickname: e.bot?.nickname || '机器人'
          };

          const resultMessages = [`执行结果:\n${resultString}`];
          const forwardMessages = resultMessages.map(msgContent => ({
            user_id: botInfo.user_id,
            nickname: botInfo.nickname,
            message: msgContent
          }));

          const forwardMsg = await global.Bot.makeForwardMsg(forwardMessages);
          await e.reply(forwardMsg);
        } catch (forwardError) {
          console.error('发送执行结果转发消息失败:', forwardError);
        }
      }

      return resultString;
      
    } catch (error) {
      const errorMessage = `执行失败: ${error.message}`;
      
      // 发送错误信息
      if (global.Bot && global.Bot.makeForwardMsg) {
        try {
          const botInfo = {
            user_id: String(e.self_id || '80000000'),
            nickname: e.bot?.nickname || '机器人'
          };

          const errorMessages = [`执行错误:\n${errorMessage}`];
          const forwardMessages = errorMessages.map(msgContent => ({
            user_id: botInfo.user_id,
            nickname: botInfo.nickname,
            message: msgContent
          }));

          const forwardMsg = await global.Bot.makeForwardMsg(forwardMessages);
          await e.reply(forwardMsg);
        } catch (forwardError) {
          console.error('发送错误信息转发消息失败:', forwardError);
        }
      }
      
      return errorMessage;
    }
  }
}