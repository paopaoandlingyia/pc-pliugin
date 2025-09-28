import Redis from 'ioredis';
import config from './config.js';

export class RedisManager extends plugin {
    static redis = null;
    static isConnected = false;

    constructor() {
        super({
            name: 'redis-manager',
            dsc: 'Redis管理器',
            event: 'message',
            priority: 5000,
            rule: [
                {
                    reg: '^#redis.*$',
                    fnc: 'handleCommand'
                }
            ]
        });

        this.initRedis();
    }

    initRedis() {
        if (!RedisManager.redis) {
            RedisManager.redis = new Redis({
                host: config.redis.host,
                port: config.redis.port,
                db: config.redis.db
            });

            RedisManager.redis.on('connect', () => {
                console.log('Redis连接成功');
                RedisManager.isConnected = true;
            });

            RedisManager.redis.on('error', (err) => {
                console.error('Redis连接错误:', err);
                RedisManager.isConnected = false;
            });

            RedisManager.redis.on('close', () => {
                console.log('Redis连接已关闭');
                RedisManager.isConnected = false;
            });
        }
    }

    async handleCommand(e) {
        if (!config.bot.adminList.includes(e.sender.user_id.toString())) {
            await e.reply('抱歉，只有管理员才能使用此命令');
            return true;
        }

        const command = e.msg.split('#redis')[1]?.trim();
        
        if (!command || command === 'help') {
            await e.reply(
`Redis管理命令：
#redis status - 查看Redis连接状态
#redis keys - 查看所有键数量
#redis clear - 清理所有键
#redis help - 显示此帮助信息`
            );
            return true;
        }

        try {
            switch (command) {
                case 'status':
                    const status = RedisManager.isConnected ? '已连接' : '未连接';
                    await e.reply(`Redis状态: ${status}`);
                    break;

                case 'keys':
                    const keys = await RedisManager.redis.keys('*');
                    await e.reply(`当前键总数: ${keys.length}\n\n主要键类型:\n${this.summarizeKeys(keys)}`);
                    break;

                case 'clear':
                    const result = await RedisManager.redis.flushdb();
                    await e.reply(result === 'OK' ? '已清理所有数据' : '清理失败');
                    break;

                default:
                    await e.reply('未知命令，请使用 #redis help 查看可用命令');
            }
        } catch (error) {
            console.error('执行Redis命令时出错:', error);
            await e.reply(`执行命令出错: ${error.message}`);
        }

        return true;
    }

    summarizeKeys(keys) {
        const summary = {};
        for (const key of keys) {
            const type = key.split(':')[0];
            summary[type] = (summary[type] || 0) + 1;
        }
        
        return Object.entries(summary)
            .map(([type, count]) => `${type}: ${count}个`)
            .join('\n');
    }
} 