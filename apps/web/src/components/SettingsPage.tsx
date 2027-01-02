import React, { useState } from 'react';
import { Button, Checkbox, Segmented, Switch } from 'antd';
import {
  ALL_PERIO_ITEMS,
  PERIO_ITEM_LABELS,
  type ChartDisplayMode,
  type PerioItem,
} from '@kqstone/perio-chart';
import {
  AppstoreAddOutlined,
  ArrowLeftOutlined,
  AudioOutlined,
  CloudServerOutlined,
  InfoCircleOutlined,
  RightOutlined,
  SafetyCertificateOutlined,
  SlidersOutlined,
} from '@ant-design/icons';
import type { DisplayPreferences } from '../preferences';
import EntryOrderSettingsCard from './EntryOrderSettingsCard';

type SettingsTab = 'account' | 'preferences' | 'voice' | 'extensions' | 'developer' | 'about';

const PERIO_ITEM_NAMES: Record<PerioItem, string> = {
  pd: '探诊深度',
  gm: '龈缘位置',
  bop: '探诊出血',
  pi: '菌斑',
  mob: '松动度',
  furc: '根分叉',
  ktw: '角化组织宽度',
  sup: '溢脓',
};

interface SettingsTabItem {
  key: SettingsTab;
  label: string;
  desc: string;
  icon: React.ReactNode;
  color: string;
}

const BASE_TABS: SettingsTabItem[] = [
  {
    key: 'account',
    label: '账号与安全',
    desc: '个人资料与密码',
    icon: <SafetyCertificateOutlined />,
    color: '#0d9488',
  },
  {
    key: 'preferences',
    label: '偏好设置',
    desc: '牙周检查表显示方式',
    icon: <SlidersOutlined />,
    color: '#1677ff',
  },
  {
    key: 'about',
    label: '关于',
    desc: '版本与说明',
    icon: <InfoCircleOutlined />,
    color: '#722ed1',
  },
];

const VOICE_TAB: SettingsTabItem = {
  key: 'voice',
  label: '语音录入',
  desc: '语音识别通道、离线模型、播报与本机审计',
  icon: <AudioOutlined />,
  color: '#0f766e',
};

const EXTENSIONS_TAB: SettingsTabItem = {
  key: 'extensions',
  label: 'DSL 扩展',
  desc: '在线获取、离线导入与管理 .pdslx 扩展包',
  icon: <AppstoreAddOutlined />,
  color: '#d97706',
};

const DEVELOPER_TAB: SettingsTabItem = {
  key: 'developer',
  label: '开发者选项',
  desc: '服务器地址与同步设置',
  icon: <CloudServerOutlined />,
  color: '#0284c7',
};

function PreferenceRow({
  title,
  desc,
  checked,
  onChange,
}: {
  title: string;
  desc: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="settings-pref-row">
      <div className="settings-pref-text">
        <div className="settings-pref-title">{title}</div>
        <div className="settings-pref-desc">{desc}</div>
      </div>
      <Switch checked={checked} onChange={onChange} aria-label={title} />
    </div>
  );
}

/**
 * Independent settings page (dental-style): left tab rail on desktop,
 * grouped list -> sub-page on mobile. Rendered as a full-screen page
 * over the workbench; the back button returns to it.
 */
export default function SettingsPage({
  username,
  preferences,
  onPreferencesChange,
  accountContent,
  voiceContent,
  extensionsContent,
  developerContent,
  initialTab,
  onClose,
}: {
  username: string;
  preferences: DisplayPreferences;
  onPreferencesChange: (prefs: DisplayPreferences) => void;
  accountContent: React.ReactNode;
  voiceContent?: React.ReactNode;
  extensionsContent?: React.ReactNode;
  developerContent?: React.ReactNode;
  initialTab?: SettingsTab;
  onClose: () => void;
}) {
  const tabs: SettingsTabItem[] = [
    BASE_TABS[0],
    BASE_TABS[1],
    ...(voiceContent ? [VOICE_TAB] : []),
    ...(extensionsContent ? [EXTENSIONS_TAB] : []),
    ...(developerContent ? [DEVELOPER_TAB] : []),
    BASE_TABS[2],
  ];
  const [tab, setTab] = useState<SettingsTab>(() => {
    if (initialTab && tabs.some((t) => t.key === initialTab)) return initialTab;
    return 'preferences';
  });
  // Mobile only: false = grouped list, true = sub-page (CSS ignores on desktop).
  const [mobileDetail, setMobileDetail] = useState(false);
  const active = tabs.find((t) => t.key === tab) ?? tabs[1];

  const openTab = (key: SettingsTab) => {
    setTab(key);
    setMobileDetail(true);
  };

  return (
    <div className="settings-page" role="dialog" aria-label="设置">
      <header className="settings-head">
        <Button
          type="text"
          icon={<ArrowLeftOutlined />}
          className="settings-back"
          onClick={() => (mobileDetail ? setMobileDetail(false) : onClose())}
        >
          <span className="settings-back-label">{mobileDetail ? '设置' : '返回'}</span>
        </Button>
        <div>
          <h1 className="settings-title">设置</h1>
          <p className="settings-subtitle">{username} · 账号、偏好与关于</p>
        </div>
      </header>

      <div className={`settings-body${mobileDetail ? ' mobile-detail' : ''}`}>
        <nav className="settings-rail" aria-label="设置分类">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              className={`settings-rail-item${tab === t.key ? ' active' : ''}`}
              onClick={() => openTab(t.key)}
            >
              <span className="settings-rail-icon" style={{ background: t.color }}>
                {t.icon}
              </span>
              <span className="settings-rail-text">
                <span className="settings-rail-label">{t.label}</span>
                <span className="settings-rail-desc">{t.desc}</span>
              </span>
              <RightOutlined className="settings-rail-arrow" />
            </button>
          ))}
        </nav>

        <section className="settings-content">
          <div className="settings-content-head">
            <h2>{active.label}</h2>
            <p>{active.desc}</p>
          </div>

          {tab === 'account' ? (
            <div className="settings-card">{accountContent}</div>
          ) : tab === 'voice' && voiceContent ? (
            voiceContent
          ) : tab === 'extensions' && extensionsContent ? (
            extensionsContent
          ) : tab === 'developer' && developerContent ? (
            developerContent
          ) : tab === 'preferences' ? (
            <>
            <div className="settings-card">
              <div className="settings-card-title">牙周检查表显示</div>
              <div className="settings-pref-row">
                <div className="settings-pref-text">
                  <div className="settings-pref-title">检查表显示方式</div>
                  <div className="settings-pref-desc">
                    经典模式保留平直 CEJ 与等宽牙位图；解剖弧形模式采用真实牙宽比例与弧形 CEJ/龈缘/探诊曲线（牙间隔斜虚线对齐录入格）。切换即时生效，不修改检查数据，工作台、指标变化、单牙对比、合并图与打印同步跟随。
                  </div>
                </div>
                <Segmented
                  aria-label="检查表显示方式"
                  value={preferences.chartDisplayMode}
                  options={[
                    { label: '经典', value: 'classic' },
                    { label: '解剖弧形', value: 'anatomic' },
                  ]}
                  onChange={(v) =>
                    onPreferencesChange({
                      ...preferences,
                      chartDisplayMode: v as ChartDisplayMode,
                    })
                  }
                />
              </div>
              <PreferenceRow
                title="倒置舌侧牙位图与录入"
                desc="开启后舌侧牙位图恢复旧版倒置方向（上颌腭侧冠朝上、下颌舌侧冠朝下），舌侧录入行同步镜像；关闭时舌侧与颊侧同向、录入顺序一致。打印跟随此设置。"
                checked={preferences.invertLingual}
                onChange={(v) => onPreferencesChange({ ...preferences, invertLingual: v })}
              />
              <PreferenceRow
                title="录入页隐藏牙位图"
                desc="开启后录入页只显示指数录入行、不显示牙位图，版面更紧凑；打印仍包含牙位图，打印效果不变。"
                checked={preferences.hideToothChart}
                onChange={(v) => onPreferencesChange({ ...preferences, hideToothChart: v })}
              />
              <div className="settings-pref-row settings-default-items-row">
                <div className="settings-pref-text">
                  <div className="settings-pref-title">默认录入指标</div>
                  <div className="settings-pref-desc">
                    每次新建检查表时默认可录入以下指标；建表后仍可在检查表右上角「录入指标」中单独修改，不影响已有检查表。至少保留一项。
                  </div>
                  <div className="settings-default-items">
                    {ALL_PERIO_ITEMS.map((item) => {
                      const checked = preferences.defaultEntryItems.includes(item);
                      return (
                        <Checkbox
                          key={item}
                          checked={checked}
                          disabled={checked && preferences.defaultEntryItems.length === 1}
                          onChange={(e) => {
                            const next = e.target.checked
                              ? ALL_PERIO_ITEMS.filter(
                                  (candidate) =>
                                    candidate === item ||
                                    preferences.defaultEntryItems.includes(candidate)
                                )
                              : preferences.defaultEntryItems.filter(
                                  (candidate) => candidate !== item
                                );
                            if (next.length > 0) {
                              onPreferencesChange({
                                ...preferences,
                                defaultEntryItems: [...next],
                              });
                            }
                          }}
                        >
                          {PERIO_ITEM_LABELS[item]} {PERIO_ITEM_NAMES[item]}
                        </Checkbox>
                      );
                    })}
                  </div>
                </div>
              </div>
              <PreferenceRow
                title="隐藏选择录入指标浮窗"
                desc="开启后检查表右上角不再显示「录入指标」浮窗入口；已为检查表设置的录入指标显示范围仍然生效。"
                checked={preferences.hideEntryItemsPanel}
                onChange={(v) =>
                  onPreferencesChange({ ...preferences, hideEntryItemsPanel: v })
                }
              />
            </div>
            <EntryOrderSettingsCard
              value={preferences.entryOrder}
              onChange={(entryOrder) => onPreferencesChange({ ...preferences, entryOrder })}
            />
            </>
          ) : (
            <div className="settings-card">
              <div className="settings-card-title">PerioChart 牙周检查表</div>
              <p className="settings-about-text">
                牙周检查表录入工具：键盘与触摸快速录入、自动保存、指标变化与 PRA
                文献参考分层、A4 打印与二维码导入。统计与 PRA
                为录入数据的计算结果，不构成诊断或治疗建议。
              </p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
