/**
 * What an app has, for the tour editor to suggest: variables, fields and
 * bookmarks.
 *
 * @module tour/app-lists
 */

import logger from '../util/logger';
import { askSessionObject, withRetries } from './engine-calls';

/**
 * Sort names, and leave out those that aren't there or come twice.
 *
 * @param {unknown[]} names - The names.
 *
 * @returns {string[]} The names in alphabetical order.
 */
const sorted = (names) =>
    [...new Set(names.filter((name) => typeof name === 'string' && name !== ''))].sort((a, b) =>
        a.localeCompare(b)
    );

/**
 * Ask the engine for a list of what the app has.
 *
 * @template T
 * @param {object} app - The app.
 * @param {object} definition - Properties of the object that gives the list.
 * @param {(layout: object) => T} pick - Takes what is wanted out of that object's layout, which must
 *   not be used later. Fails if the layout doesn't have the list, so that it is asked for again.
 *
 * @returns {Promise<T>} What is wanted.
 */
const readList = (app, definition, pick) =>
    withRetries(() =>
        askSessionObject(app, definition, async (list) => pick(await list.getLayout()))
    );

/**
 * List the variables in an app, without the reserved and system ones.
 *
 * @param {object} app - The app.
 *
 * @returns {Promise<string[]>} Variable names in alphabetical order. Empty if they can't be read.
 */
export async function listVariables(app) {
    try {
        return await readList(
            app,
            { qInfo: { qType: 'VariableList' }, qVariableListDef: { qType: 'variable' } },
            (layout) => sorted((layout.qVariableList.qItems || []).map((item) => item?.qName))
        );
    } catch (err) {
        logger.warn('Could not list the variables in the app:', err);
        return [];
    }
}

/**
 * List the fields in an app, without hidden and system ones. The fields that
 * Qlik makes from a date, such as `Date.autoCalendar.Year`, are included.
 *
 * @param {object} app - The app.
 *
 * @returns {Promise<string[]>} Field names in alphabetical order. Empty if they can't be read.
 */
export async function listFields(app) {
    try {
        return await readList(
            app,
            { qInfo: { qType: 'FieldList' }, qFieldListDef: { qShowDerivedFields: true } },
            (layout) =>
                sorted(
                    (layout.qFieldList.qItems || []).flatMap((item) => [
                        item?.qName,
                        ...(item?.qDerivedFieldData?.qDerivedFieldLists || []).flatMap((calendar) =>
                            (calendar?.qFieldDefs || []).map((field) => field?.qName)
                        ),
                    ])
                )
        );
    } catch (err) {
        logger.warn('Could not list the fields in the app:', err);
        return [];
    }
}

/**
 * A bookmark, as the tour editor lists it.
 *
 * @typedef {object} ListedBookmark
 * @property {string} id - Its ID.
 * @property {string} title - Its title, or an empty text.
 * @property {boolean} published - Whether others than its owner can see it in a published app.
 */

/**
 * List the bookmarks in an app that the user can see.
 *
 * @param {object} app - The app.
 *
 * @returns {Promise<ListedBookmark[]|null>} The bookmarks by title, or null if they can't be read:
 *   then nothing can be said about which ones the app has.
 */
export async function listBookmarks(app) {
    try {
        return await readList(
            app,
            {
                qInfo: { qType: 'BookmarkList' },
                qBookmarkListDef: { qType: 'bookmark', qData: { title: '/qMetaDef/title' } },
            },
            (layout) =>
                (layout.qBookmarkList.qItems || [])
                    .filter((item) => typeof item?.qInfo?.qId === 'string')
                    .map((item) => ({
                        id: item.qInfo.qId,
                        title: String(item.qMeta?.title || item.qData?.title || ''),
                        published: item.qMeta?.published === true,
                    }))
                    .sort((a, b) => a.title.localeCompare(b.title))
        );
    } catch (err) {
        logger.warn('Could not list the bookmarks in the app:', err);
        return null;
    }
}

/**
 * Whether a bookmark was saved with the layout of the charts, such as their
 * sorting, or the position of cyclic dimensions. Applying it changes those
 * too, and nothing puts them back.
 *
 * @param {object} app - The app.
 * @param {string} id - The bookmark's ID.
 *
 * @returns {Promise<boolean>} True if it was. False also if the bookmark can't be read.
 */
export async function bookmarkChangesLayout(app, id) {
    try {
        const layout = await withRetries(async () => (await app.getBookmark(id)).getLayout());
        const { qPatches, qGroupStates, qCyclicGroupStates } = layout?.qBookmark ?? {};
        return [qPatches, qGroupStates, qCyclicGroupStates].some((list) => list?.length > 0);
    } catch (err) {
        logger.debug(`Could not read bookmark ${id}:`, err);
        return false;
    }
}
