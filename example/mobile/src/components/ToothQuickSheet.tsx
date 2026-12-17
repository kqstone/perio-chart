import React from 'react';
import { Button, Divider, Drawer, Flex, InputNumber, Segmented, Space, Switch, Tag, Typography } from 'antd';
import {
  TOOTH_TYPE_CONFIG,
  createDefaultToothData,
  isMolar,
  isUpperMolar,
  normalizePlaque,
  type ToothData,
  type ToothFieldValue,
  type ToothType,
} from '../../../../src/types';

const { Text } = Typography;

interface ToothQuickSheetProps {
  fdi: number | null;
  data: ToothData | null;
  onClose: () => void;
  onChange: (fdi: number, field: keyof ToothData, value: ToothFieldValue) => void;
}

const SITE_LABELS = ['近中', '中央', '远中'] as const;

export const ToothQuickSheet: React.FC<ToothQuickSheetProps> = ({
  fdi,
  data,
  onClose,
  onChange,
}) => {
  if (fdi == null || !data) {
    return null;
  }

  const isDisabled = ['missing', 'bridge', 'removable'].includes(data.tooth_type);
  const isFurcDisabled = isDisabled || data.tooth_type === 'implant';
  const molar = isMolar(fdi);
  const upperMolar = isUpperMolar(fdi);
  const plaque = normalizePlaque(data.plaque);
  const furcBuccal = data.furcation_buccal?.[0] ?? 0;
  const furcLingual = data.furcation_lingual ?? (upperMolar ? [0, 0] : [0]);

  const updateTriple = (
    field: 'probing_depth_buccal' | 'probing_depth_lingual' | 'recession_buccal' | 'recession_lingual',
    idx: number,
    val: number,
  ) => {
    const next = [...data[field]] as [number, number, number];
    next[idx] = val;
    onChange(fdi, field, next);
  };

  const toggleBop = (field: 'bleeding_buccal' | 'bleeding_lingual', idx: number) => {
    const next = [...data[field]] as [boolean, boolean, boolean];
    next[idx] = !next[idx];
    onChange(fdi, field, next);
  };

  const togglePlaque = (idx: 0 | 1 | 2 | 3) => {
    const next = [...plaque] as [boolean, boolean, boolean, boolean];
    next[idx] = !next[idx];
    onChange(fdi, 'plaque', next);
  };

  const handleResetTooth = () => {
    const blank = createDefaultToothData();
    onChange(fdi, 'tooth_type', blank.tooth_type);
    onChange(fdi, 'mobility', blank.mobility ?? null);
    onChange(fdi, 'probing_depth_buccal', blank.probing_depth_buccal);
    onChange(fdi, 'probing_depth_lingual', blank.probing_depth_lingual);
    onChange(fdi, 'recession_buccal', blank.recession_buccal);
    onChange(fdi, 'recession_lingual', blank.recession_lingual);
    onChange(fdi, 'bleeding_buccal', blank.bleeding_buccal);
    onChange(fdi, 'bleeding_lingual', blank.bleeding_lingual);
    onChange(fdi, 'plaque', blank.plaque ?? [false, false, false, false]);
    onChange(fdi, 'furcation_buccal', blank.furcation_buccal ?? null);
    onChange(fdi, 'furcation_lingual', blank.furcation_lingual ?? null);
  };

  return (
    <Drawer
      title={`牙位 ${fdi} 快捷编辑`}
      placement="bottom"
      height="78vh"
      open={fdi != null}
      onClose={onClose}
      destroyOnHidden
      extra={
        <Button size="small" onClick={handleResetTooth}>
          清空该牙
        </Button>
      }
    >
      <Flex vertical gap={12}>
        <div>
          <Text strong style={{ display: 'block', marginBottom: 6 }}>
            牙型
          </Text>
          <Space wrap size={[6, 6]}>
            {(Object.keys(TOOTH_TYPE_CONFIG) as ToothType[]).map((type) => (
              <Tag.CheckableTag
                key={type}
                checked={data.tooth_type === type}
                onChange={() => onChange(fdi, 'tooth_type', type)}
                style={{
                  border: '1px solid #d9d9d9',
                  padding: '3px 10px',
                  fontSize: 12,
                }}
              >
                {TOOTH_TYPE_CONFIG[type].symbol} {TOOTH_TYPE_CONFIG[type].label}
              </Tag.CheckableTag>
            ))}
          </Space>
        </div>

        <Flex align="center" justify="space-between">
          <Text strong>松动度 (Mob)</Text>
          <Segmented
            disabled={data.tooth_type === 'missing'}
            value={data.mobility ?? 0}
            onChange={(v) => onChange(fdi, 'mobility', Number(v))}
            options={[
              { label: '0', value: 0 },
              { label: 'I°', value: 1 },
              { label: 'II°', value: 2 },
              { label: 'III°', value: 3 },
            ]}
          />
        </Flex>

        <Divider style={{ margin: '4px 0' }} />

        <Text strong>颊侧 (Buccal)：PD / REC / BOP</Text>
        <div className="quick-site-grid">
          {SITE_LABELS.map((label, idx) => (
            <div className="quick-site-cell" key={`b-${label}`}>
              <Text type="secondary" style={{ fontSize: 11 }}>
                {label}
              </Text>
              <InputNumber
                size="small"
                min={0}
                max={20}
                disabled={isDisabled}
                value={data.probing_depth_buccal[idx]}
                onChange={(v) => updateTriple('probing_depth_buccal', idx, Number(v ?? 0))}
                prefix="PD"
                style={{ width: '100%' }}
              />
              <InputNumber
                size="small"
                min={-10}
                max={20}
                disabled={isDisabled}
                value={data.recession_buccal[idx]}
                onChange={(v) => updateTriple('recession_buccal', idx, Number(v ?? 0))}
                prefix="REC"
                style={{ width: '100%' }}
              />
              <Flex align="center" gap={6}>
                <Text style={{ fontSize: 11 }}>BOP</Text>
                <Switch
                  size="small"
                  disabled={isDisabled}
                  checked={data.bleeding_buccal[idx]}
                  onChange={() => toggleBop('bleeding_buccal', idx)}
                />
              </Flex>
            </div>
          ))}
        </div>

        <Text strong>舌 / 腭侧 (Lingual)：PD / REC / BOP</Text>
        <div className="quick-site-grid">
          {SITE_LABELS.map((label, idx) => (
            <div className="quick-site-cell" key={`l-${label}`}>
              <Text type="secondary" style={{ fontSize: 11 }}>
                {label}
              </Text>
              <InputNumber
                size="small"
                min={0}
                max={20}
                disabled={isDisabled}
                value={data.probing_depth_lingual[idx]}
                onChange={(v) => updateTriple('probing_depth_lingual', idx, Number(v ?? 0))}
                prefix="PD"
                style={{ width: '100%' }}
              />
              <InputNumber
                size="small"
                min={-10}
                max={20}
                disabled={isDisabled}
                value={data.recession_lingual[idx]}
                onChange={(v) => updateTriple('recession_lingual', idx, Number(v ?? 0))}
                prefix="REC"
                style={{ width: '100%' }}
              />
              <Flex align="center" gap={6}>
                <Text style={{ fontSize: 11 }}>BOP</Text>
                <Switch
                  size="small"
                  disabled={isDisabled}
                  checked={data.bleeding_lingual[idx]}
                  onChange={() => toggleBop('bleeding_lingual', idx)}
                />
              </Flex>
            </div>
          ))}
        </div>

        <div>
          <Text strong style={{ display: 'block', marginBottom: 6 }}>
            菌斑 (Plq)
          </Text>
          <Space wrap>
            {(['近中', '颊侧', '远中', '舌侧'] as const).map((label, idx) => (
              <Tag.CheckableTag
                key={label}
                checked={!isDisabled && plaque[idx]}
                onChange={() => !isDisabled && togglePlaque(idx as 0 | 1 | 2 | 3)}
                style={{ border: '1px solid #d9d9d9', padding: '2px 10px' }}
              >
                {label}
              </Tag.CheckableTag>
            ))}
          </Space>
        </div>

        {molar ? (
          <div>
            <Text strong style={{ display: 'block', marginBottom: 6 }}>
              根分叉病变 (Furc)
            </Text>
            <Space orientation="vertical" style={{ width: '100%' }}>
              <Flex align="center" justify="space-between">
                <Text>颊侧</Text>
                <Segmented
                  disabled={isFurcDisabled}
                  value={furcBuccal}
                  onChange={(v) => onChange(fdi, 'furcation_buccal', [Number(v)])}
                  options={[
                    { label: '0', value: 0 },
                    { label: 'I', value: 1 },
                    { label: 'II', value: 2 },
                    { label: 'III', value: 3 },
                  ]}
                />
              </Flex>
              {upperMolar ? (
                <>
                  <Flex align="center" justify="space-between">
                    <Text>近舌</Text>
                    <Segmented
                      disabled={isFurcDisabled}
                      value={furcLingual[0] ?? 0}
                      onChange={(v) => onChange(fdi, 'furcation_lingual', [Number(v), furcLingual[1] ?? 0])}
                      options={[
                        { label: '0', value: 0 },
                        { label: 'I', value: 1 },
                        { label: 'II', value: 2 },
                        { label: 'III', value: 3 },
                      ]}
                    />
                  </Flex>
                  <Flex align="center" justify="space-between">
                    <Text>远舌</Text>
                    <Segmented
                      disabled={isFurcDisabled}
                      value={furcLingual[1] ?? 0}
                      onChange={(v) => onChange(fdi, 'furcation_lingual', [furcLingual[0] ?? 0, Number(v)])}
                      options={[
                        { label: '0', value: 0 },
                        { label: 'I', value: 1 },
                        { label: 'II', value: 2 },
                        { label: 'III', value: 3 },
                      ]}
                    />
                  </Flex>
                </>
              ) : (
                <Flex align="center" justify="space-between">
                  <Text>舌侧</Text>
                  <Segmented
                    disabled={isFurcDisabled}
                    value={furcLingual[0] ?? 0}
                    onChange={(v) => onChange(fdi, 'furcation_lingual', [Number(v)])}
                    options={[
                      { label: '0', value: 0 },
                      { label: 'I', value: 1 },
                      { label: 'II', value: 2 },
                      { label: 'III', value: 3 },
                    ]}
                  />
                </Flex>
              )}
            </Space>
          </div>
        ) : null}
      </Flex>
    </Drawer>
  );
};
