/* eslint-disable react-refresh/only-export-components -- npm 包对外同时导出 Provider、hook 与函数，fast refresh 约束不适用于库入口 */
import React, { createContext, useContext, useMemo } from 'react';
import {
  DEFAULT_ENTRY_ORDER,
  buildEntryRankMap,
  entryCellKey,
  normalizeEntryOrder,
  type EntryOrderConfig,
  type EntrySide,
} from './entrySequence';
import { ALL_PERIO_ITEMS, normalizeVisibleItems, type PerioItem } from './visibleItems';

export interface EntryOrderContextValue {
  config: EntryOrderConfig;
  rankMap: Map<string, number>;
  skipFilled: boolean;
  getTabIndex: (fdi: number, metric: PerioItem, side?: EntrySide, siteIdx?: number) => number;
}

const DEFAULT_RANK_MAP = buildEntryRankMap(DEFAULT_ENTRY_ORDER, ALL_PERIO_ITEMS);

const DEFAULT_CONTEXT_VALUE: EntryOrderContextValue = {
  config: DEFAULT_ENTRY_ORDER,
  rankMap: DEFAULT_RANK_MAP,
  skipFilled: false,
  getTabIndex: (fdi, metric, side, siteIdx = 0) =>
    DEFAULT_RANK_MAP.get(entryCellKey(fdi, metric, side, siteIdx)) ?? 0,
};

const EntryOrderContext = createContext<EntryOrderContextValue>(DEFAULT_CONTEXT_VALUE);

export function serializeEntryOrderKey(config: EntryOrderConfig): string {
  return [
    config.scope,
    config.quadrantOrder.join(','),
    config.sideFlow,
    config.firstSide,
    config.siteOrder,
    config.toothInternalOrder,
    config.metricOrder.join(','),
    config.skipFilled ? '1' : '0',
  ].join('|');
}

export const EntryOrderProvider: React.FC<{
  entryOrder?: Partial<EntryOrderConfig> | null;
  visibleItems?: readonly PerioItem[] | null;
  children: React.ReactNode;
}> = ({ entryOrder, visibleItems, children }) => {
  const normalized = normalizeEntryOrder(entryOrder);
  const configSig = serializeEntryOrderKey(normalized);
  const itemsSig = normalizeVisibleItems(visibleItems).join(',');

  // Recompute only when traversal settings or visible indicators actually change,
  // ignoring unstable object/array identities from host renders.
  const value = useMemo<EntryOrderContextValue>(() => {
    const config = normalizeEntryOrder(entryOrder);
    const items = normalizeVisibleItems(visibleItems);
    const rankMap = buildEntryRankMap(config, items);
    return {
      config,
      rankMap,
      skipFilled: config.skipFilled,
      getTabIndex: (fdi, metric, side, siteIdx = 0) =>
        rankMap.get(entryCellKey(fdi, metric, side, siteIdx)) ?? 0,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configSig, itemsSig]);

  return (
    <EntryOrderContext.Provider value={value}>
      {children}
    </EntryOrderContext.Provider>
  );
};

export function useEntryOrder(): EntryOrderContextValue {
  return useContext(EntryOrderContext);
}

/** Internal helper so standalone ToothColumn can either inherit or override Provider. */
export const OptionalEntryOrderProvider: React.FC<{
  entryOrder?: Partial<EntryOrderConfig> | null;
  visibleItems?: readonly PerioItem[] | null;
  children: React.ReactNode;
}> = ({ entryOrder, visibleItems, children }) => {
  if (!entryOrder) return <>{children}</>;
  return (
    <EntryOrderProvider entryOrder={entryOrder} visibleItems={visibleItems}>
      {children}
    </EntryOrderProvider>
  );
};
