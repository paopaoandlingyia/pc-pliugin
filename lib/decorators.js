export function wrapWithAdminCheck(method) {
    return async function(e, ...args) {
        if (e.isGroup && !(await this.checkAdminPermission(e))) {
            await e.reply('只有管理员才能操作此命令');
            return true;
        }
        return method.apply(this, [e, ...args]);
    };
}

export function wrapWithErrorHandler(method) {
    return async function(e, ...args) {
        try {
            return await method.apply(this, [e, ...args]);
        } catch (error) {
            console.error(`Error in ${method.name}:`, error);
            await e.reply(`执行过程中出现错误: ${error.message}`);
            return true;
        }
    };
} 