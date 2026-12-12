import { generateUUID } from './uuid';

/**
 * The tours given an id in this session, by object id, tour index and
 * number of tours, so that each is given one only once.
 *
 * @type {Set<string>}
 */
const givenIds = new Set();

/**
 * Give every tour of an object a tourId, for tours added in the property
 * panel, which has no way to set one.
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
 * @returns {Promise<'saved'|'none'|'linked'>} Whether ids were saved, none were missing, or the object is a linked copy.
 */
export async function addMissingTourIds(model, layout, given = givenIds) {
    if (!layout?.tours?.some((tour) => !tour.tourId)) return 'none';
    // A linked copy gets its tourIds when the master renders, in its edit
    // view, as writing the master from a copy on a sheet would need edit
    // rights the viewer may not have.
    if (layout.qExtendsId) return 'linked';
    const props = await model.getProperties();
    // The link may show only in the properties
    if (props.qExtendsId) return 'linked';
    if (!Array.isArray(props.tours)) return 'none';
    const objectId = props.qInfo?.qId ?? layout.qInfo?.qId;
    const patches = [];
    props.tours.forEach((tour, index) => {
        const key = `${objectId}:${index}:${props.tours.length}`;
        if (tour.tourId || given.has(key)) return;
        given.add(key);
        patches.push({
            qOp: 'add',
            qPath: `/tours/${index}/tourId`,
            qValue: JSON.stringify(generateUUID()),
        });
    });
    if (patches.length === 0) return 'none';
    await model.applyPatches(patches, false);
    return 'saved';
}
