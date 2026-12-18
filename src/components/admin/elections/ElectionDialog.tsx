import React, { useEffect, useRef } from 'react';

interface ElectionDialogProps {
  isOpen: boolean;
  onClose: () => void;
  labelledBy: string;
  maxWidthClass?: string;
  /**
   * Set true for sensitive one-time modals (e.g., plaintext access code sheet)
   * where accidental backdrop click or Escape should not dismiss the modal.
   */
  preventLightDismiss?: boolean;
  children: React.ReactNode;
}

export const ElectionDialog: React.FC<ElectionDialogProps> = ({
  isOpen,
  onClose,
  labelledBy,
  maxWidthClass = 'max-w-2xl',
  preventLightDismiss = false,
  children,
}) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [isOpen]);

  const handleBackdropClick = (e: React.MouseEvent<HTMLDialogElement>) => {
    if (preventLightDismiss) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!('closedBy' in HTMLDialogElement.prototype) && e.target === dialog) {
      const rect = dialog.getBoundingClientRect();
      const clickedOutside =
        e.clientX < rect.left ||
        e.clientX > rect.right ||
        e.clientY < rect.top ||
        e.clientY > rect.bottom;
      if (clickedOutside) {
        dialog.close();
      }
    }
  };

  const handleCancel = (e: React.SyntheticEvent<HTMLDialogElement>) => {
    if (preventLightDismiss) {
      e.preventDefault();
    }
  };

  const closedByAttr = preventLightDismiss
    ? ({ closedby: 'none' } as React.DialogHTMLAttributes<HTMLDialogElement>)
    : ({ closedby: 'any' } as React.DialogHTMLAttributes<HTMLDialogElement>);

  return (
    <dialog
      ref={dialogRef}
      {...closedByAttr}
      aria-labelledby={labelledBy}
      onClose={() => {
        if (isOpenRef.current) {
          onClose();
        }
      }}
      onCancel={handleCancel}
      onClick={handleBackdropClick}
      className={`w-[calc(100%-2rem)] ${maxWidthClass} m-auto p-0 rounded-2xl bg-white border border-slate-200/90 shadow-2xl backdrop:bg-slate-900/50 backdrop:backdrop-blur-xs text-left open:flex open:flex-col max-h-[90vh]`}
    >
      {isOpen ? children : null}
    </dialog>
  );
};

export default ElectionDialog;
