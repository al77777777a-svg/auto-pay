'use strict';
/**
 * Puts the slash commands on the Discord server.
 * Right after the bot is invited Discord can need a few seconds, so this can try again.
 *
 * @param {() => Promise<unknown>} put   sends the commands to Discord
 * @param {{retries?:number, delayMs?:number, log?:object, sleep?:Function}} [options]
 * @returns {Promise<boolean>}  true when the commands are loaded
 */
async function registerCommands(put, { retries = 0, delayMs = 4000, log = console, sleep } = {}) {
    const wait = sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    for (let attempt = 0; ; attempt++) {
        try {
            log.log('🔄 Loading Slash Commands...');
            await put();
            log.log('✅ Commands Loaded Successfully!');
            return true;
        } catch (error) {
            if (attempt >= retries) {
                log.error('❌ Error registering commands:', error);
                return false;
            }
            await wait(delayMs);
        }
    }
}

module.exports = { registerCommands };
