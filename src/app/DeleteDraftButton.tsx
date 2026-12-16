import { Trash2, X } from "lucide-react";
import { useRef, useState } from "react";
import type { SharedDraftState } from "./sharedDraft";

type Props = {
  shared: SharedDraftState;
  disabled: boolean;
  onConfirm: () => Promise<void>;
};

export function DeleteDraftButton({ shared, disabled, onConfirm }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [target, setTarget] = useState<{ id: string; revision: number; label: string } | null>(null);
  const { draftId, document, status } = shared;
  const unavailable = disabled || status !== "ready" || !draftId;
  const changed = target && (target.id !== draftId || target.revision !== document.revision);

  function open() {
    if (unavailable) return;
    const { name, code } = document.definition;
    setTarget({ id: draftId, revision: document.revision, label: `${name || "未命名组件"} · ${code || "未编码"}` });
    dialog.current?.showModal();
    cancel.current?.focus();
  }

  function confirm() {
    if (!target || changed || unavailable) return;
    dialog.current?.close();
    void onConfirm();
  }

  return <>
    <button type="button" className="ghost delete-draft" disabled={unavailable} aria-haspopup="dialog" onClick={open}>
      <Trash2 size={15}/>删除草稿
    </button>
    <dialog ref={dialog} className="delete-draft-dialog" aria-labelledby="delete-draft-title"
      aria-describedby="delete-draft-target delete-draft-warning" onClose={() => setTarget(null)}
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
      <div>
        <header>
          <h2 id="delete-draft-title"><Trash2 size={18}/>删除组件草稿？</h2>
          <button type="button" className="icon-button" aria-label="关闭" onClick={() => dialog.current?.close()}><X size={18}/></button>
        </header>
        <strong id="delete-draft-target">{target?.label}</strong>
        <p id="delete-draft-warning">草稿、附件和编辑记录将永久删除，无法恢复。已发布版本不受影响。</p>
        {changed && <p role="alert">草稿已更新或切换，请关闭弹窗后重新核对。</p>}
        <footer>
          <button ref={cancel} type="button" className="ghost" onClick={() => dialog.current?.close()}>取消</button>
          <button type="button" className="primary" disabled={unavailable || !!changed} onClick={confirm}>确认删除</button>
        </footer>
      </div>
    </dialog>
  </>;
}
