export default {
    // 机器人基础设置
    bot: {
        name: '',
        adminList: [''],
        maxHistoryLength: 20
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
        model: 'gemini-flash-latest'
    },

    // 模型设置
    model: {
        default: 'gemini-flash-latest'
    },

    // 文件路径设置
    paths: {
        characterDir: './plugins/PC-plugin/characters',
        defaultCharacter: 'nosystem'
    },

    // Redis设置
    redis: {
        host: '127.0.0.1',
        port: 6379,
        db: 0
    }
};