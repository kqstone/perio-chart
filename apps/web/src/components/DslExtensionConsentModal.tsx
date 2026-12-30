import React, { useMemo, useState } from 'react';
import { Alert, Button, Checkbox, Flex, Modal, Typography } from 'antd';
import { WarningOutlined } from '@ant-design/icons';
import {
  buildExtensionConsentCopy,
  computeConsentTextSha256,
} from '@kqstone/dsl-ext-runtime';

const { Paragraph, Text } = Typography;

export interface DslExtensionConsentModalProps {
  open: boolean;
  extensionName: string;
  extensionVersion: string;
  riskSummary?: string;
  previousConsentedVersion?: string | null;
  confirming?: boolean;
  onCancel: () => void;
  /** Decision 6B: single checkbox confirmation; no confirmation phrase typing. */
  onConfirm: (consentTextSha256: string) => void;
}

export const DslExtensionConsentModal: React.FC<DslExtensionConsentModalProps> = ({
  open,
  extensionName,
  extensionVersion,
  riskSummary,
  previousConsentedVersion,
  confirming = false,
  onCancel,
  onConfirm,
}) => {
  const [checked, setChecked] = useState(false);

  const copy = useMemo(
    () => buildExtensionConsentCopy(extensionName, extensionVersion, 'zh', riskSummary),
    [extensionName, extensionVersion, riskSummary],
  );
  const consentHash = useMemo(() => computeConsentTextSha256(copy), [copy]);

  const handleClose = () => {
    setChecked(false);
    onCancel();
  };

  const handleOk = () => {
    if (!checked) return;
    onConfirm(consentHash);
    setChecked(false);
  };

  return (
    <Modal
      open={open}
      onCancel={handleClose}
      destroyOnHidden
      width={560}
      title={(
        <Flex align="center" gap={8}>
          <WarningOutlined style={{ color: '#d97706' }} />
          <span>{copy.title}</span>
        </Flex>
      )}
      footer={[
        <Button key="cancel" onClick={handleClose}>
          取消
        </Button>,
        <Button
          key="confirm"
          type="primary"
          disabled={!checked}
          loading={confirming}
          onClick={handleOk}
        >
          确认开启 / 使用
        </Button>,
      ]}
    >
      <Flex vertical gap={10}>
        {previousConsentedVersion && previousConsentedVersion !== extensionVersion ? (
          <Alert
            type="warning"
            showIcon
            title={copy.versionChangeNotice(previousConsentedVersion, extensionVersion)}
          />
        ) : null}

        <Alert
          type="warning"
          showIcon
          title="非临床用途强提示"
          description="请务必仔细阅读以下风险说明与责任归属："
        />

        <Flex vertical gap={6} style={{ padding: '4px 2px' }}>
          {copy.paragraphs.map((p) => (
            <Paragraph key={p} style={{ marginBottom: 4, fontSize: 13 }}>
              {p}
            </Paragraph>
          ))}
        </Flex>

        <Checkbox checked={checked} onChange={(e) => setChecked(e.target.checked)}>
          <Text strong style={{ fontSize: 13 }}>
            {copy.checkboxLabel}
          </Text>
        </Checkbox>
      </Flex>
    </Modal>
  );
};
