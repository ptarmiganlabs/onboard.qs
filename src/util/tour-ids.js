import { generateUUID } from './uuid';

/**
 * Give every tour of an object a tourId, for tours added in the property
 * panel, which has no way to set one.
 *
 * The ids go on the tours as stored in the properties, and nothing else on
 * them changes. The layout's tours can't be written back instead: Sense has
 * evaluated their formulas there, so every tour name, button text or step
 * text written as a formula would be saved as the text it showed (#385).
 *
 * A linked copy of a master item is left alone: its tours are the
 * master's, and its own properties can't change them (#375).
 *
 * @param {object} model - The object's model, with getProperties() and setProperties().
 * @param {object} layout - The object's layout.
 * @returns {Promise<'saved'|'none'|'linked'>} Whether ids were saved, none were missing, or the object is a linked copy.
 */
export async function addMissingTourIds(model, layout) {
    if (!layout?.tours?.some((tour) => !tour.tourId)) return 'none';
    // A linked copy gets its tourIds when the master renders, in its edit
    // view, as writing the master from a copy on a sheet would need edit
    // rights the viewer may not have.
    if (layout.qExtendsId) return 'linked';
    const props = await model.getProperties();
    // The link may show only in the properties
    if (props.qExtendsId) return 'linked';
    if (!Array.isArray(props.tours) || props.tours.every((tour) => tour.tourId)) return 'none';
    props.tours = props.tours.map((tour) =>
        tour.tourId ? tour : { ...tour, tourId: generateUUID() }
    );
    await model.setProperties(props);
    return 'saved';
}
