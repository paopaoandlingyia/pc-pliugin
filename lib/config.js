export default {
    // 机器人基础设置
    bot: {
        name: '',
        adminList: [''],
        maxHistoryLength: 25
    },

    // API设置
    api: {
        url: '/v1/chat/completions',
        key: ''
    },

    // GeminiSearch API设置
    gemini: {
        baseUrl: 'https://generativelanguage.googleapis.com',
        key: 'YOUR_GEMINI_API_KEY_HERE',
        model: 'gemini-2.0-flash'
    },

    // 模型设置
    model: {
        default: 'gemini-2.0-flash-exp',
        available: ['gemini-1.5-pro-002', 'gpt-3.5-turbo'] // 可选的模型列表
    },

    // 文件路径设置
    paths: {
        characterDir: './plugins/PC-plugin/characters',
        defaultCharacter: 'black'
    },

    // Redis设置
    redis: {
        host: '127.0.0.1',
        port: 6379,
        db: 0
    }
};