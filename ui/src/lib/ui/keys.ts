/**
 * 묶음 안 어디서든 Esc = 닫기·취소(인라인 확인·분할 칸 상세·이름 바꾸기). {@attach onEscape(fn)} 로 단다.
 * 안쪽에서 이미 처리한 Esc(defaultPrevented)는 건드리지 않고, 처리하면 바깥으로 올려 보내지 않는다.
 */
export function onEscape(fn: () => void) {
  return (node: HTMLElement): (() => void) => {
    const handler = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      fn();
    };
    node.addEventListener("keydown", handler);
    return () => node.removeEventListener("keydown", handler);
  };
}

/**
 * `/` = 검색 칸으로(B-10). 입력 중(글상자·선택 상자·편집 영역)에는 가로채지 않는다.
 * 검색 칸에 {@attach slashFocus} 로 단다.
 */
export function slashFocus(node: HTMLInputElement): () => void {
  const handler = (event: KeyboardEvent) => {
    if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
    const target = event.target as HTMLElement | null;
    if (target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) return;
    event.preventDefault();
    node.focus();
    node.select();
  };
  window.addEventListener("keydown", handler);
  return () => window.removeEventListener("keydown", handler);
}
