import { describe, it, expect } from 'vitest';
import { articleMenuItems, menuAnchor } from './articleMenu';

const base = { url: 'https://example.com/a', read: false, starred: false };

describe('articleMenuItems', () => {
  it('liste les huit entrées, dans l’ordre, pour un article non lu et non favori avec URL', () => {
    expect(articleMenuItems(base, false, true)).toEqual([
      { kind: 'openSource', labelKey: 'articleRow.openSource', group: 1 },
      { kind: 'toggleRead', labelKey: 'articleRow.markRead', group: 2 },
      { kind: 'markAboveRead', labelKey: 'articleRow.markAboveRead', group: 2 },
      { kind: 'markBelowRead', labelKey: 'articleRow.markBelowRead', group: 2 },
      { kind: 'toggleStar', labelKey: 'articleRow.addStar', group: 3 },
      { kind: 'toggleReadLater', labelKey: 'articleRow.addReadLater', group: 3 },
      { kind: 'labels', labelKey: 'articleRow.labels', group: 3 },
      { kind: 'copyLink', labelKey: 'articleRow.copyLink', group: 3 },
    ]);
  });

  // Retouche visuelle (décidée avec le propriétaire) : trois blocs séparés
  // par un filet — 1 : ouvrir à la source ; 2 : marquer lu et ses deux
  // marquages de plage ; 3 : favoris, à lire plus tard, copier le lien.
  it('range chaque entrée dans le bon groupe, y compris quand certaines sont absentes', () => {
    expect(articleMenuItems(base, false, false).map((i) => ({ kind: i.kind, group: i.group }))).toEqual([
      { kind: 'openSource', group: 1 },
      { kind: 'toggleRead', group: 2 },
      { kind: 'toggleStar', group: 3 },
      { kind: 'toggleReadLater', group: 3 },
      { kind: 'labels', group: 3 },
      { kind: 'copyLink', group: 3 },
    ]);
  });

  it('les libellés suivent l’état de l’article, sauf ceux des deux marquages de plage', () => {
    const labels = articleMenuItems({ ...base, read: true, starred: true }, true, true).map((i) => i.labelKey);
    expect(labels).toEqual([
      'articleRow.openSource',
      'articleRow.markUnread',
      'articleRow.markAboveRead',
      'articleRow.markBelowRead',
      'articleRow.removeStar',
      'articleRow.removeReadLater',
      'articleRow.labels',
      'articleRow.copyLink',
    ]);
  });

  it("sans URL http(s), pas d'« Ouvrir l'original » ; « Copier le lien » reste (copier n'exécute rien)", () => {
    const kinds = articleMenuItems({ ...base, url: 'javascript:alert(1)' }, false, true).map((i) => i.kind);
    expect(kinds).not.toContain('openSource');
    expect(kinds).toContain('copyLink');
  });

  it('« Partager… » ferme la liste là où le système sait partager une page, pas ailleurs', () => {
    const last = (url: string, share: boolean) => articleMenuItems({ ...base, url }, false, true, share).at(-1);
    expect(last(base.url, true)).toEqual({ kind: 'share', labelKey: 'articleRow.share', group: 3 });
    expect(last(base.url, false)?.kind).toBe('copyLink');
    expect(last('', true)?.kind).toBe('labels');
    // `navigator.share` refuse une telle adresse.
    expect(last('javascript:alert(1)', true)?.kind).toBe('copyLink');
  });

  it('garde les deux marquages de plage même sans URL — ils ne dépendent pas du lien', () => {
    expect(articleMenuItems({ ...base, url: '' }, false, true).map((i) => i.kind)).toEqual([
      'toggleRead', 'markAboveRead', 'markBelowRead', 'toggleStar', 'toggleReadLater', 'labels',
    ]);
  });

  // Décision du propriétaire : en Favoris et À lire plus tard, l'action du
  // store se refuse déjà (`canMarkAllRead`) — mais une entrée de menu qui ne
  // fait rien est plus déroutante qu'une entrée absente. `canMarkRange` porte
  // ce refus jusqu'au menu.
  it('efface les deux marquages de plage quand canMarkRange est faux — Favoris / À lire plus tard', () => {
    expect(articleMenuItems(base, false, false).map((i) => i.kind)).toEqual([
      'openSource', 'toggleRead', 'toggleStar', 'toggleReadLater', 'labels', 'copyLink',
    ]);
  });

  it('garde les six autres entrées, dans l’ordre, quand canMarkRange est faux', () => {
    expect(articleMenuItems({ ...base, read: true, starred: true }, true, false).map((i) => i.labelKey)).toEqual([
      'articleRow.openSource',
      'articleRow.markUnread',
      'articleRow.removeStar',
      'articleRow.removeReadLater',
      'articleRow.labels',
      'articleRow.copyLink',
    ]);
  });
});

describe('menuAnchor', () => {
  it('opens at the pointer for a mouse right-click', () => {
    expect(menuAnchor({ clientX: 120, clientY: 45 }, { left: 10, bottom: 300 })).toEqual({ x: 120, y: 45 });
  });

  it('opens under the row when the keyboard Menu key fired it (clientX = clientY = 0)', () => {
    expect(menuAnchor({ clientX: 0, clientY: 0 }, { left: 10, bottom: 300 })).toEqual({ x: 10, y: 300 });
  });
});
