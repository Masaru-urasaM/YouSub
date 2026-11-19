/**
 * options-modal.js — Accessible confirmation dialog helper for the Options page.
 */
export function getConfirmModalEls(doc = document) {
  return {
    confirmModal: doc.getElementById('confirm-modal'),
    modalTitle: doc.getElementById('modal-title'),
    modalMessage: doc.getElementById('modal-message'),
    modalCancelBtn: doc.getElementById('modal-cancel-btn'),
    modalConfirmBtn: doc.getElementById('modal-confirm-btn'),
  };
}

export function resolveOptionsMsg(i18nFn, key, fallback) {
  if (typeof i18nFn === 'function') {
    const val = i18nFn(key, fallback);
    if (val) return val;
  }
  try {
    if (typeof browser !== 'undefined' && browser.i18n?.getMessage) {
      return browser.i18n.getMessage(key) || fallback;
    }
  } catch {
    // Ignore outside extension runtime
  }
  return fallback;
}

export function showConfirmModal(modalEls, title, message, onConfirm) {
  const { confirmModal, modalTitle, modalMessage, modalCancelBtn, modalConfirmBtn } = modalEls;
  if (!confirmModal) return;

  modalTitle.textContent = title;
  modalMessage.textContent = message;

  // A11y: remember the element that opened the modal so focus can return to it
  const opener = document.activeElement;

  const handleConfirm = () => {
    closeModal();
    onConfirm();
  };

  const handleCancel = () => {
    closeModal();
  };

  const handleKeydown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      handleCancel();
    }
  };

  const closeModal = () => {
    confirmModal.classList.add('hidden');
    modalConfirmBtn.removeEventListener('click', handleConfirm);
    modalCancelBtn.removeEventListener('click', handleCancel);
    confirmModal.removeEventListener('keydown', handleKeydown);
    if (opener && typeof opener.focus === 'function') opener.focus();
  };

  modalConfirmBtn.addEventListener('click', handleConfirm);
  modalCancelBtn.addEventListener('click', handleCancel);
  confirmModal.addEventListener('keydown', handleKeydown);

  confirmModal.onclick = (e) => {
    if (e.target === confirmModal) closeModal();
  };

  confirmModal.classList.remove('hidden');
  modalCancelBtn.focus();
}
