import { Modal } from './Modal';

interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/** 危险操作确认框：默认焦点在「取消」，避免 Enter 误确认。 */
export function ConfirmDialog({ title, message, confirmLabel, onConfirm, onCancel }: ConfirmDialogProps): JSX.Element {
  return (
    <Modal
      title={title}
      narrow
      onClose={onCancel}
      initialFocus="#confirm-cancel"
      footer={<>
        <button id="confirm-cancel" className="btn btn-secondary" onClick={onCancel}>取消</button>
        <button className="btn btn-danger" onClick={onConfirm}>{confirmLabel}</button>
      </>}
    >
      <p style={{ margin: 0, color: 'var(--text)', fontSize: 'var(--fs-body)' }}>{message}</p>
    </Modal>
  );
}
