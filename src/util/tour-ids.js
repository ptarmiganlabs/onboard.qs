import { generateUUID } from './uuid';

/**
 * The tours given an id in this session, so that each is given one only
 * once: by object id and the tour's cId, the key the property panel gives
 * each tour it adds or duplicates and Undo puts back; by object id, tour
 * index and number of tours for a tour without one.
 *
 * @type {Set<string>}
 */
const givenIds = new Set();

/**
 * The property that holds the id of the object the tour ids were given in
 * (#389). Sense's Copy and Paste carries it to the new object with the tours,
 * so an object whose own id differs is a copy, or was moved there.
 */
export const TOUR_IDS_OWNER = 'tourIdsObjectId';

/** The engine's error code for an object that isn't there (LOCERR_GENERIC_NOT_FOUND). */
const NOT_FOUND = 2;

/**
 * How an object relates to the object its tour ids were given in.
 *
 * - 'copy': that object is still there, so this one was pasted from it and
 *   its tours need ids of their own.
 * - 'kept': the ids are this object's alone. That object is gone, as after
 *   Cut and Paste or a paste from another app, or it now links to this one,
 *   as when this object is the master item made from it.
 * - 'unknown': it couldn't be told, so nothing is changed.
 *
 * @param {object} app - The app, with getObject().
 * @param {string} ownerId - The id of the object the tour ids were given in.
 * @param {string} objectId - This object's id.
 * @returns {Promise<'copy'|'kept'|'unknown'>} How the two objects relate.
 */
async function relationToOwner(app, ownerId, objectId) {
    if (typeof app?.getObject !== 'function') return 'unknown';
    let ownerProps;
    try {
        const owner = await app.getObject(ownerId);
        ownerProps = await owner.getProperties();
    } catch (error) {
        // enigma.js gives the engine's code on the error, Sense's own wrapper under .error
        const code = error?.code ?? error?.error?.code;
        return code === NOT_FOUND ? 'kept' : 'unknown';
    }
    return ownerProps?.qExtendsId === objectId ? 'kept' : 'copy';
}

/**
 * Whether each tour needs a new tourId: it has none, or an earlier tour
 * has the same one.
 *
 * @param {object[]} tours - The object's tours.
 * @returns {boolean[]} For each tour, whether it needs a new id.
 */
function needsNewId(tours) {
    const seen = new Set();
    return tours.map((tour) => {
        if (!tour?.tourId) return true;
        if (seen.has(tour.tourId)) return true;
        seen.add(tour.tourId);
        return false;
    });
}

/**
 * New tour ids for a pasted copy: one for every tour, and the table of each
 * old id and the id that takes its place (#389). A link from one of the
 * copy's tours to another of its own must be changed through that table, so
 * it doesn't lead to the object copied from (#370).
 *
 * @param {object[]} tours - The copy's tours, with the ids of the object copied from.
 * @returns {{ids: string[], newIdFor: Map<string, string>}} A new id for each tour, by index, and the new id for each old one.
 */
export function idsForCopy(tours) {
    const ids = tours.map(() => generateUUID());
    const newIdFor = new Map();
    tours.forEach((tour, index) => {
        // Of two tours with one id, a link to it led to the first
        if (tour?.tourId && !newIdFor.has(tour.tourId)) newIdFor.set(tour.tourId, ids[index]);
    });
    return { ids, newIdFor };
}

/**
 * Give every tour a tourId no other tour in the app has. Tours added in the
 * property panel have none, as the panel has no way to set one, and a tour
 * copied with the panel's Duplicate has the original's (#387). The first
 * tour with an id keeps it, so the original keeps its own and only the copy
 * gets a new one.
 *
 * An object pasted with Sense's Copy and Paste has all the tour ids of the
 * object it was copied from (#389). Each object records its own id in
 * TOUR_IDS_OWNER, so a pasted copy finds another object's id there; when that
 * object is still in the app, every tour of the copy gets a new id. An object
 * saved before the record existed is given it, keeping its ids, so copies
 * made before then aren't told apart.
 *
 * Only the ids are written, each as a patch of its own tour. The layout's
 * tours can't be written back instead: Sense has evaluated their formulas
 * there, so every tour name, button text or step text written as a formula
 * would be saved as the text it showed (#385). Patching only the ids also
 * leaves alone whatever the property panel saves meanwhile.
 *
 * A tour is given an id, and an object its record, only once in a session.
 * When Sense's Undo takes them back off, they stay off until the next
 * session, so a further Undo can reach the Add Tour or Paste itself instead
 * of being met by new ids each time.
 *
 * A linked copy of a master item is left alone: its tours are the
 * master's, and its own properties can't change them (#375).
 *
 * @param {object} model - The object's model, with getProperties() and applyPatches().
 * @param {object} layout - The object's layout.
 * @param {object} [options] - Options.
 * @param {object} [options.app] - The app, with getObject(), to tell a copy from a moved object.
 * @param {Set<string>} [options.given] - The tours and objects given ids already; the session's by default.
 * @returns {Promise<'saved'|'none'|'linked'>} Whether ids were saved, none were needed, or the object is a linked copy.
 */
export async function ensureUniqueTourIds(model, layout, { app, given = givenIds } = {}) {
    if (!Array.isArray(layout?.tours) || layout.tours.length === 0) return 'none';
    // An object whose record was undone reads its properties at each change
    // for the rest of the session; that read is the price of a lasting Undo
    const ownsIds = Boolean(layout.qInfo?.qId) && layout[TOUR_IDS_OWNER] === layout.qInfo.qId;
    if (ownsIds && !needsNewId(layout.tours).includes(true)) return 'none';
    // A linked copy gets its tourIds when the master renders, in its edit
    // view, as writing the master from a copy on a sheet would need edit
    // rights the viewer may not have.
    if (layout.qExtendsId) return 'linked';
    const props = await model.getProperties();
    // The link may show only in the properties
    if (props.qExtendsId) return 'linked';
    if (!Array.isArray(props.tours) || props.tours.length === 0) return 'none';
    const objectId = props.qInfo?.qId ?? layout.qInfo?.qId;
    const patches = [];

    const owner = props[TOUR_IDS_OWNER];
    const ownerKey = `${objectId}:owner`;
    let pasted = false;
    if (objectId && owner !== objectId && !given.has(ownerKey)) {
        const relation = owner ? await relationToOwner(app, owner, objectId) : 'kept';
        // Asked once a session: an object copied from that can't be read now
        // is asked about again in the next session, not at every change
        given.add(ownerKey);
        if (relation !== 'unknown') {
            pasted = relation === 'copy';
            patches.push({
                qOp: owner ? 'replace' : 'add',
                qPath: `/${TOUR_IDS_OWNER}`,
                qValue: JSON.stringify(objectId),
            });
        }
    }

    if (pasted) {
        const { ids } = idsForCopy(props.tours);
        props.tours.forEach((tour, index) => {
            patches.push({
                qOp: tour?.tourId ? 'replace' : 'add',
                qPath: `/tours/${index}/tourId`,
                qValue: JSON.stringify(ids[index]),
            });
        });
        await model.applyPatches(patches, false);
        return 'saved';
    }

    const needed = needsNewId(props.tours);
    props.tours.forEach((tour, index) => {
        const key = tour?.cId
            ? `${objectId}:cId:${tour.cId}`
            : `${objectId}:${index}:${props.tours.length}`;
        if (!needed[index] || given.has(key)) return;
        given.add(key);
        patches.push({
            qOp: tour?.tourId ? 'replace' : 'add',
            qPath: `/tours/${index}/tourId`,
            qValue: JSON.stringify(generateUUID()),
        });
    });
    if (patches.length === 0) return 'none';
    await model.applyPatches(patches, false);
    return 'saved';
}
