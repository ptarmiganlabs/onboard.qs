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
 * Give every tour of an object a tourId of its own. Tours added in the
 * property panel have none, as the panel has no way to set one, and a tour
 * copied with the panel's Duplicate has the original's (#387). The first
 * tour with an id keeps it, so the original keeps its own and only the copy
 * gets a new one.
 *
 * Only the ids are written, each as a patch of its own tour. The layout's
 * tours can't be written back instead: Sense has evaluated their formulas
 * there, so every tour name, button text or step text written as a formula
 * would be saved as the text it showed (#385). Patching only the ids also
 * leaves alone whatever the property panel saves meanwhile.
 *
 * A tour is given an id only once in a session. When Sense's Undo takes the
 * id back off, it stays off until the next session, so a further Undo can
 * reach the Add Tour itself instead of being met by a new id each time.
 *
 * A linked copy of a master item is left alone: its tours are the
 * master's, and its own properties can't change them (#375).
 *
 * @param {object} model - The object's model, with getProperties() and applyPatches().
 * @param {object} layout - The object's layout.
 * @param {Set<string>} [given] - The tours given an id already; the session's by default.
 * @returns {Promise<'saved'|'none'|'linked'>} Whether ids were saved, none were needed, or the object is a linked copy.
 */
export async function ensureUniqueTourIds(model, layout, given = givenIds) {
    if (!Array.isArray(layout?.tours) || !needsNewId(layout.tours).includes(true)) return 'none';
    // A linked copy gets its tourIds when the master renders, in its edit
    // view, as writing the master from a copy on a sheet would need edit
    // rights the viewer may not have.
    if (layout.qExtendsId) return 'linked';
    const props = await model.getProperties();
    // The link may show only in the properties
    if (props.qExtendsId) return 'linked';
    if (!Array.isArray(props.tours)) return 'none';
    const objectId = props.qInfo?.qId ?? layout.qInfo?.qId;
    const needed = needsNewId(props.tours);
    const patches = [];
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
