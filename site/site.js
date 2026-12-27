const copy = document.querySelector("#copy");
const hint = document.querySelector(".hint");
const original = hint.textContent;
let timer;
copy.onclick = async () => {
  clearTimeout(timer);
  try {
    await navigator.clipboard.writeText(copy.querySelector("code").textContent);
    hint.textContent = "Copied. Paste the command in your terminal.";
  } catch {
    const selection = window.getSelection();
    selection.selectAllChildren(copy.querySelector("code"));
    hint.textContent = "Select Copy or press Ctrl+C / ⌘C.";
  }
  timer = setTimeout(() => { hint.textContent = original; }, 4000);
};
const preview = document.querySelector("#preview");
const screenshot = preview.querySelector("img");
const summaries = {
  overview: document.querySelector("#summary").textContent,
  logs: "Open the browser test preview. The first error shows focus on the document body. Select Next to find the skipped menu in the tab order.",
  runners: "Open Runners. Three runners are online with an Auto limit of four. A draining runner finishes its current job. Fat enables the fat-operation label. The demo is read-only."
};
for (const button of document.querySelectorAll("[data-id]")) {
  button.onclick = () => {
    const id = button.dataset.id;
    for (const other of document.querySelectorAll("[data-id]")) other.setAttribute("aria-pressed", String(other === button));
    preview.href = "screenshots/" + id + ".png";
    screenshot.src = preview.href;
    screenshot.alt = button.textContent + " screenshot at full size";
    document.querySelector("#summary").textContent = summaries[id];
  };
}
