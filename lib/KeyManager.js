export class KeyManager {
    static getKey(e, type) {
        const scope = e.isGroup ? 'group' : 'private';
        const id = e.isGroup ? e.group_id : e.sender.user_id;
        return `${scope}:${id}:${type}`;
    }

    static getConversationKey(e) {
        return this.getKey(e, 'conversation');
    }

    static getModelKey(e) {
        return this.getKey(e, 'model');
    }

    static getCharacterKey(e) {
        return this.getKey(e, 'character');
    }

    static getEnabledKey(e) {
        return this.getKey(e, 'enabled');
    }

    static getToolsEnabledKey(e) {
        return this.getKey(e, 'tools_enabled');
    }

    static getRunModelKey(e) {
        return `run_model:${e.sender.user_id}`;
    }

    static getRunCharacterKey(e) {
        return `run_character:${e.sender.user_id}`;
    }

    static getLockKey(e) {
        return this.getKey(e, 'conversation_lock');
    }
} 