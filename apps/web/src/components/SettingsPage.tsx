import React, { useState } from 'react';
import { Button, Switch } from 'antd';
import {
  ArrowLeftOutlined,
  InfoCircleOutlined,
  RightOutlined,
  SafetyCertificateOutlined,
  SlidersOutlined,
} from '@ant-design/icons';
import type { DisplayPreferences } from '../preferences';

type SettingsTab = 'account' | 'preferences' | 'about';

const TABS: Array<{
  key: SettingsTab;
  label: string;
  desc: string;
  icon: React.ReactNode;
  color: string;
}> = [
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
  onClose,
}: {
  username: string;
  preferences: DisplayPreferences;
  onPreferencesChange: (prefs: DisplayPreferences) => void;
  accountContent: React.ReactNode;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<SettingsTab>('preferences');
  // Mobile only: false = grouped list, true = sub-page (CSS ignores on desktop).
  const [mobileDetail, setMobileDetail] = useState(false);
  const active = TABS.find((t) => t.key === tab) ?? TABS[1];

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
          {TABS.map((t) => (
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
          ) : tab === 'preferences' ? (
            <div className="settings-card">
              <div className="settings-card-title">牙周检查表显示</div>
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
              <PreferenceRow
                title="隐藏选择录入项目浮窗"
                desc="开启后检查表右上角不再显示「录入项目」浮窗入口；已为检查表设置的录入项目显示范围仍然生效。"
                checked={preferences.hideEntryItemsPanel}
                onChange={(v) =>
                  onPreferencesChange({ ...preferences, hideEntryItemsPanel: v })
                }
              />
            </div>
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
