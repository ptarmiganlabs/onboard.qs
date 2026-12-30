/**
 * The names of an app's variables, for the tour editor to suggest.
 *
 * @module tour/variable-list
 */

import logger from '../util/logger';

/**
 * List the variables in an app, without the reserved and system ones.
 *
 * The engine lists variables only through an object, so one is made for the
 * question and removed again. It is a session object, which is never saved in
 * the app.
 *
 * @param {object} app - The app.
 *
 * @returns {Promise<string[]>} Variable names in alphabetical order. Empty if they can't be read.
 */
export async function listVariables(app) {
    let list;
    try {
        list = await app.createSessionObject({
            qInfo: { qType: 'VariableList' },
            qVariableListDef: { qType: 'variable' },
        });
        const layout = await list.getLayout();
        const names = (layout?.qVariableList?.qItems || [])
            .map((item) => item?.qName)
            .filter((name) => typeof name === 'string' && name !== '');
        return [...new Set(names)].sort((a, b) => a.localeCompare(b));
    } catch (err) {
        logger.warn('Could not list the variables in the app:', err);
        return [];
    } finally {
        if (list) {
            // Not awaited: the names are there, and a failure only leaves an
            // object behind that goes away with the session
            Promise.resolve(app.destroySessionObject(list.id)).catch((err) =>
                logger.debug('Could not remove the list of variables:', err)
            );
        }
    }
}
