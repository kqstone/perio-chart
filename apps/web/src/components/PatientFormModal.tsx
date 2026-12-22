import React, { useEffect, useState } from 'react';
import { Form, Input, Modal, Select } from 'antd';
import { ApiError, type Gender, type PatientPayload } from '../api';

interface PatientFormModalProps {
  open: boolean;
  mode: 'create' | 'edit';
  initialValues?: PatientPayload;
  onCancel: () => void;
  /** Resolve on success (modal closes); throw to keep the modal open. */
  onSubmit: (values: PatientPayload) => Promise<void>;
}

/**
 * Shared create/edit patient dialog. Master data is edited explicitly
 * here (confirm to save), unlike the chart which auto-saves.
 */
export const PatientFormModal: React.FC<PatientFormModalProps> = ({
  open,
  mode,
  initialValues,
  onCancel,
  onSubmit,
}) => {
  const [form] = Form.useForm<PatientPayload>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      form.setFieldsValue(
        initialValues ?? { name: '', record_no: '', gender: '', birth_date: '', phone: '' }
      );
    }
  }, [form, initialValues, open]);

  const handleOk = async () => {
    let values: PatientPayload;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    setSubmitting(true);
    try {
      await onSubmit({
        name: values.name.trim(),
        record_no: (values.record_no || '').trim(),
        gender: values.gender || '',
        birth_date: values.birth_date || '',
        phone: (values.phone || '').trim(),
      });
    } catch (err) {
      // Record-number conflict: inline error, keep input and stay open.
      const message = err instanceof Error ? err.message : '保存失败';
      const isRecordNoConflict =
        (err instanceof ApiError && err.code === 'RECORD_NO_TAKEN') ||
        message.includes('病历号') && message.includes('已存在');
      if (isRecordNoConflict) {
        form.setFields([{ name: 'record_no', errors: [message] }]);
        form.getFieldInstance('record_no')?.focus?.();
      } else {
        form.setFields([{ name: 'name', errors: [message] }]);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title={mode === 'create' ? '新建患者' : '修改基本信息'}
      okText={mode === 'create' ? '保存并进入检查表' : '保存'}
      cancelText="取消"
      maskClosable={false}
      confirmLoading={submitting}
      onOk={() => void handleOk()}
      onCancel={onCancel}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" preserve={false}>
        <Form.Item
          name="name"
          label="姓名"
          rules={[{ required: true, whitespace: true, message: '请填写患者姓名' }]}
        >
          <Input size="large" placeholder="请输入患者姓名" autoFocus />
        </Form.Item>
        <Form.Item
          name="record_no"
          label={mode === 'create' ? '病历号（留空自动生成）' : '病历号'}
          rules={
            mode === 'edit'
              ? [{ required: true, whitespace: true, message: '病历号不能为空' }]
              : []
          }
        >
          <Input size="large" placeholder={mode === 'create' ? '留空自动生成' : '病历号'} />
        </Form.Item>
        <Form.Item name="gender" label="性别">
          <Select<Gender>
            size="large"
            options={[
              { value: '', label: '未填写' },
              { value: 'male', label: '男' },
              { value: 'female', label: '女' },
            ]}
          />
        </Form.Item>
        <Form.Item name="phone" label="联系电话">
          <Input size="large" placeholder="可选" inputMode="tel" />
        </Form.Item>
        <Form.Item
          name="birth_date"
          label="出生日期"
          rules={[
            {
              validator: (_rule, value: string) => {
                if (!value) return Promise.resolve();
                if (value > new Date().toISOString().slice(0, 10)) {
                  return Promise.reject(new Error('出生日期不能晚于今天'));
                }
                return Promise.resolve();
              },
            },
          ]}
        >
          <Input size="large" type="date" />
        </Form.Item>
      </Form>
    </Modal>
  );
};
