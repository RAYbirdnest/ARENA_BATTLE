/** innerHTML에 넣을 글자 (닉네임 등 사용자가 정한 글자는 반드시 거친다) */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
}
