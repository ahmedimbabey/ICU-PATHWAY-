// Sample supply items and stores. Edit this file to change them; no other code needs to change.
const item = (id, name) => ({ id, name });

export const SUPPLIES = [
  item('dressing_pack', 'Dressing pack'),
  item('suture_absorbable', 'Suture (absorbable)'),
  item('suture_non_absorbable', 'Suture (non-absorbable)'),
  item('iv_cannula', 'IV cannula'),
  item('giving_set', 'Giving set'),
  item('syringe_10ml', 'Syringe 10 mL'),
  item('urinary_catheter', 'Urinary catheter'),
  item('central_line_kit', 'Central line kit'),
  item('arterial_line_kit', 'Arterial line kit'),
  item('chest_drain_kit', 'Chest drain kit'),
  item('et_tube', 'ET tube'),
  item('gloves', 'Surgical gloves (pair)'),
  item('gown', 'Gown'),
  item('swabs_pack', 'Swabs pack'),
  item('drape_pack', 'Drape pack'),
];

// One store per area.
export const STORES = { icu: 'ICU store', ward: 'Ward store', er: 'ER store', theatre: 'Theatre store' };
