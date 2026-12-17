import React, { useState } from 'react';
import { App, Button, Form, Input, Modal, Popconfirm, Select, Space, Switch, Table, Tag, Typography } from 'antd';
import type { TableProps } from 'antd';
import { PlusOutlined } from '@ant-design/icons';

import { CHART_TYPE_OPTIONS, type PerioChartTemplate } from './templateTypes';
import { errorMessage } from './errorMessage';

const { Title, Paragraph } = Typography;

const TYPE_LABEL: Record<string, string> = Object.fromEntries(
  CHART_TYPE_OPTIONS.map((item) => [item.value, item.label]),
);

export const PerioTemplatesPage: React.FC<{
  templates: PerioChartTemplate[];
  loading?: boolean;
  onCreate: (payload: { name: string; chart_type: string; is_default?: boolean }) => Promise<PerioChartTemplate>;
  onEdit: (id: string) => void;
  onDelete: (id: string) => Promise<void>;
}> = ({ templates, loading, onCreate, onEdit, onDelete }) => {
  const { message } = App.useApp();
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [form] = Form.useForm();

  const columns: NonNullable<TableProps<PerioChartTemplate>['columns']> = [
    { title: '名称', dataIndex: 'name', ellipsis: true },
    {
      title: '类型',
      dataIndex: 'chart_type',
      width: 180,
      render: (value: string) => TYPE_LABEL[value] || value,
    },
    {
      title: '默认',
      dataIndex: 'is_default',
      width: 80,
      render: (value: boolean) => (value ? <Tag color="blue">默认</Tag> : null),
    },
    {
      title: '样图',
      dataIndex: 'has_sample',
      width: 80,
      render: (value: boolean) => (value ? '已上传' : '未上传'),
    },
    {
      title: '操作',
      width: 160,
      render: (_, row) => (
        <Space>
          <Button type="link" size="small" onClick={() => onEdit(row.id)}>
            编辑
          </Button>
          <Popconfirm
            title="删除该模板？"
            onConfirm={() => {
              void onDelete(row.id)
                .then(() => message.success('已删除'))
                .catch((error) => message.error(errorMessage(error, '删除失败')));
            }}
          >
            <Button type="link" size="small" danger>
              删除
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <div style={{ padding: 24, maxWidth: 1100 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16 }}>
        <div>
          <Title level={3} style={{ marginTop: 0 }}>
            牙周表模板
          </Title>
          <Paragraph type="secondary">
            导入一张真实检查表，先框住表区（检查表本身），再拖动格子微调。识别时先判断类型，再按该模板的表区结构对齐。
          </Paragraph>
        </div>
        <Button type="primary" icon={<PlusOutlined />} onClick={() => setOpen(true)}>
          新建模板
        </Button>
      </div>

      <Table
        rowKey="id"
        loading={loading}
        columns={columns}
        dataSource={templates}
        pagination={false}
      />

      <Modal
        title="新建牙周表模板"
        open={open}
        onCancel={() => setOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={creating}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          initialValues={{ chart_type: 'florida_software', is_default: true }}
          onFinish={(values) => {
            setCreating(true);
            void onCreate(values)
              .then((row) => {
                message.success('已创建模板');
                setOpen(false);
                form.resetFields();
                onEdit(row.id);
              })
              .catch((error) => message.error(errorMessage(error, '创建失败')))
              .finally(() => setCreating(false));
          }}
        >
          <Form.Item name="name" label="名称" rules={[{ required: true, message: '请填写名称' }]}>
            <Input placeholder="例如：Florida Probe 标准打印" maxLength={120} />
          </Form.Item>
          <Form.Item name="chart_type" label="表类型">
            <Select options={CHART_TYPE_OPTIONS} />
          </Form.Item>
          <Form.Item name="is_default" label="设为该类型默认模板" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};
