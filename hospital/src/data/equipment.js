// Sample equipment. Edit this file to change the types or how many there are; no other code needs to change.
export const EQUIPMENT_TYPES = {
  vent: { label: 'Ventilator', count: 6 },
  pump: { label: 'Infusion pump', count: 12 },
  monitor: { label: 'Patient monitor', count: 10 },
  bipap: { label: 'BiPAP machine', count: 3 },
  scd: { label: 'Compression device', count: 6 },
};

// The numbered items: VENT-01, VENT-02, …
export const equipmentItems = () => Object.entries(EQUIPMENT_TYPES).flatMap(([type, { count }]) =>
  Array.from({ length: count }, (_, i) => ({ id: `${type.toUpperCase()}-${String(i + 1).padStart(2, '0')}`, type })));
