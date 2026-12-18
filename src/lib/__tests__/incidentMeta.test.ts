import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { incidentMeta, INCIDENT_META } from '../incidentMeta';
import type { ReliabilityIncident } from '../types';
import IncidentList from '@/components/IncidentList';

describe('incident display in Reliability and Settings', () => {
  it('keeps the current score labels and icons', () => {
    for (const [key, meta] of Object.entries(INCIDENT_META)) {
      expect(incidentMeta(key)).toBe(meta);
    }
  });

  it.each(['legacy_type', 'toString', '__proto__', undefined, null, '', 123])(
    'renders %s without assigning a score change',
    value => {
      expect(incidentMeta(value)).toMatchObject({ badge: 'badge-slate', delta: '' });
    },
  );

  it('renders mixed historical and current records without dropping any rows', () => {
    const rows = ['no_show', 'legacy_type', null, 'covered'].map((type, index) => ({
      id: String(index), staff_id: 'staff', date: '2026-12-18', created_at: '2026-12-18T01:00:00Z',
      incident_type: type as ReliabilityIncident['incident_type'],
      notes: index === 1 ? 'Historical entry' : undefined,
    }));
    const html = renderToStaticMarkup(createElement(IncidentList, { rows }));
    expect(html.match(/<li /g)).toHaveLength(4);
    expect(html).toContain('legacy type');
    expect(html).toContain('Historical entry');
    expect(html).toContain('Unclassified');
    expect(html).toContain(INCIDENT_META.no_show.delta);
    expect(html).toContain('+10%');
    expect(html.match(/Unmapped type/g)).toHaveLength(2);
  });
});
