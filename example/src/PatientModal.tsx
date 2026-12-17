import React, { useEffect } from 'react';
import { Form, Input, Modal, Select } from 'antd';
import type { Gender, PatientDetail, PatientPayload } from './api';

interface PatientModalProps {
  open: boolean;
  editingPatient: PatientDetail | null;
  submitting: boolean;
  onCancel: () => void;
  onSubmit: (values: PatientPayload) => void;
}

export const PatientModal: React.FC<PatientModalProps> = ({
  open,
  editingPatient,
  submitting,
  onCancel,
  onSubmit,
}) => {
  const [form] = Form.useForm<PatientPayload>();

  useEffect(() => {
    if (!open) return;
    if (editingPatient) {
      form.setFieldsValue({
        name: editingPatient.name,
        gender: editingPatient.gender || '',
        birth_date: editingPatient.birth_date || '',
        record_no: editingPatient.record_no,
      });
    } else {
      form.resetFields();
      form.setFieldsValue({
        name: '',
        gender: '' as Gender,
        birth_date: '',
        record_no: '',
      });
    }
  }, [open, editingPatient, form]);

  const handleOk = async () => {
    const values = await form.validateFields();
    onSubmit({
      name: values.name.trim(),
      gender: values.gender || '',
      birth_date: values.birth_date || '',
      record_no: (values.record_no || '').trim(),
    });
  };

  return (
    <Modal
      open={open}
      title={editingPatient ? '编辑患者档案' : '新建患者档案'}
      okText={editingPatient ? '保存修改' : '创建患者'}
      cancelText="取消"
      confirmLoading={submitting}
      onCancel={onCancel}
      onOk={handleOk}
      destroyOnHidden
      width={440}
    >
      <Form form={form} layout="vertical" style={{ marginTop: 12 }}>
        <Form.Item
          name="name"
          label="姓名"
          rules={[{ required: true, message: '请输入患者姓名' }]}
        >
          <Input placeholder="请输入患者姓名" maxLength={40} autoFocus />
        </Form.Item>

        <Form.Item
          name="record_no"
          label="病历号"
          rules={editingPatient ? [{ required: true, message: '病历号不能为空' }] : []}
          extra={editingPatient ? undefined : '留空将自动生成唯一病历号'}
        >
          <Input placeholder="如 P20261217-001（可选）" maxLength={40} />
        </Form.Item>

        <Form.Item name="gender" label="性别">
          <Select
            options={[
              { label: '未填写', value: '' },
              { label: '男', value: 'male' },
              { label: '女', value: 'female' },
            ]}
          />
        </Form.Item>

        <Form.Item name="birth_date" label="出生日期">
          <Input type="date" max={new Date().toISOString().slice(0, 10)} />
        </Form.Item>
      </Form>
    </Modal>
  );
};
