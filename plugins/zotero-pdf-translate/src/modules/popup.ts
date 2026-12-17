import { SVGIcon } from "../utils/config";
import { config } from "../../package.json";
import { getString } from "../utils/locale";
import { getPref, setPref } from "../utils/prefs";
import { addTranslateTask, getLastTranslateTask } from "../utils/task";
import { slice } from "../utils/str";
import {
  cycleSelectedRate,
  cycleSelectedVoice,
  getSelectedRate,
  getSelectedVoice,
  getTTSState,
  hasReadableText,
  isSingleWordText,
  subscribeTTSStatus,
  toggleSpeakText,
} from "./tts";

const SPEAKER_ICON_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-inline-end:5px;flex-shrink:0"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;
const STOP_ICON_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" style="margin-inline-end:5px;flex-shrink:0"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>`;

let ttsSubscribed = false;

function refreshPopupTTSButtons(popup: HTMLDivElement | null) {
  if (!popup) return;
  const idPrefix = popup.getAttribute(`${config.addonRef}-prefix`);
  if (!idPrefix) return;
  const playBtn = popup.querySelector(
    `#${idPrefix}-tts-play`,
  ) as HTMLButtonElement | null;
  const voiceBtn = popup.querySelector(
    `#${idPrefix}-tts-voice`,
  ) as HTMLButtonElement | null;
  const rateBtn = popup.querySelector(
    `#${idPrefix}-tts-rate`,
  ) as HTMLButtonElement | null;

  const { status } = getTTSState();
  const voice = getSelectedVoice();
  const rate = getSelectedRate();

  if (playBtn) {
    if (status === "loading") {
      playBtn.innerHTML = `${SPEAKER_ICON_SVG}Loading…`;
    } else if (status === "playing") {
      playBtn.innerHTML = `${STOP_ICON_SVG}Stop`;
    } else {
      playBtn.innerHTML = `${SPEAKER_ICON_SVG}Read`;
    }
  }
  if (voiceBtn) {
    voiceBtn.textContent = voice.shortLabel;
    voiceBtn.title = `Voice: ${voice.label} (click to switch)`;
  }
  if (rateBtn) {
    rateBtn.textContent = `${rate.toFixed(rate === 1 ? 1 : 2)}x`;
    rateBtn.title = `Speed: ${rate}x (click to switch)`;
  }
}

function ensureTTSSubscribed() {
  if (ttsSubscribed) return;
  ttsSubscribed = true;
  subscribeTTSStatus(() => {
    refreshPopupTTSButtons(addon.data.popup.currentPopup || null);
  });
}

export function updateReaderPopup() {
  const popup = addon.data.popup.currentPopup;
  if (!popup) {
    return;
  }
  const enablePopup = getPref("enablePopup");
  const hidePopupTextarea = getPref("enableHidePopupTextarea") as boolean;
  Array.from(popup.querySelectorAll(`.${config.addonRef}-readerpopup`)).forEach(
    (elem) => ((elem as HTMLElement).hidden = !enablePopup),
  );

  const idPrefix = popup?.getAttribute(`${config.addonRef}-prefix`);
  const makeId = (type: string) => `${idPrefix}-${type}`;
  const audiobox = popup?.querySelector(
    `#${makeId("audiobox")}`,
  ) as HTMLDivElement;
  const translateButton = popup?.querySelector(
    `#${makeId("translate")}`,
  ) as HTMLDivElement;
  const ttsBar = popup?.querySelector(
    `#${makeId("ttsbar")}`,
  ) as HTMLDivElement | null;
  const textarea = popup?.querySelector(
    `#${makeId("text")}`,
  ) as HTMLTextAreaElement;
  const addToNoteButton = popup?.querySelector(
    `#${makeId("addtonote")}`,
  ) as HTMLDivElement;

  const updateHidden = (elem: HTMLElement | null, hidden: boolean) => {
    if (!elem) return;
    if (hidden) {
      elem.style.display = "none";
    } else {
      elem.style.removeProperty("display");
    }
  };

  if (!enablePopup) {
    updateHidden(audiobox, true);
    updateHidden(translateButton, true);
    updateHidden(ttsBar, true);
    updateHidden(textarea, true);
    updateHidden(addToNoteButton, true);
    return;
  }
  const task = getLastTranslateTask({ type: "text" });
  if (!task) {
    return;
  }
  popup.setAttribute("translate-task-id", task.id);

  const showTTS = hasReadableText(task.raw || addon.data.translate.selectedText);
  if (ttsBar) {
    ttsBar.style.display = showTTS ? "flex" : "none";
    refreshPopupTTSButtons(popup);
  }

  if (task.audio.length > 0 && getPref("showPlayBtn")) {
    audiobox.innerHTML = "";
    updateHidden(audiobox, false);
    ztoolkit.UI.appendElement(
      {
        tag: "fragment",
        children: task.audio.map((audioData) => ({
          tag: "button",
          namespace: "html",
          classList: ["toolbar-button", "wide-button"],
          attributes: {
            tabindex: "-1",
            title: audioData.text,
          },
          properties: {
            innerHTML: `🔊 ${audioData.text}`,
            onclick: () => {
              new (ztoolkit.getGlobal("Audio"))(audioData.url).play();
            },
          },
          styles: { whiteSpace: "nowrap", flexGrow: "1" },
        })),
      },
      audiobox,
    );
  }

  if (task.audio.length > 0 && getPref("showPlayBtn") && getPref("autoPlay")) {
    const firstAudio = task.audio[0];
    const audio = new (ztoolkit.getGlobal("Audio"))(firstAudio.url);
    audio.play();
  }

  const hideTranslateButton = task.status !== "waiting";
  updateHidden(translateButton, hideTranslateButton);

  switch (task.langto?.split("-")[0]) {
    case "ar":
    case "fa":
    case "he":
      textarea.style.direction = "rtl";
      break;
    default:
      textarea.style.direction = "ltr";
  }

  textarea.hidden = hidePopupTextarea || !hideTranslateButton;
  textarea.value = task.result || task.raw;
  textarea.style.fontSize = `${getPref("fontSize")}px`;
  textarea.style.lineHeight = `${
    Number(getPref("lineHeight")) * Number(getPref("fontSize"))
  }px`;

  const enableAddToNote = getPref("enableNote") as boolean;
  if (
    !Zotero.getMainWindow().ZoteroContextPane.activeEditor ||
    !enableAddToNote
  ) {
    updateHidden(addToNoteButton, true);
  }

  updatePopupSize(popup, textarea);
}

export function buildReaderPopup(
  event: _ZoteroTypes.Reader.EventParams<"renderTextSelectionPopup">,
) {
  const { reader, doc, append } = event;
  const annotation = event.params.annotation;
  const popup = doc.querySelector(".selection-popup") as HTMLDivElement;
  addon.data.popup.currentPopup = popup;
  popup.style.maxWidth = "none";
  popup.setAttribute(
    `${config.addonRef}-prefix`,
    `${config.addonRef}-${reader._instanceID}`,
  );

  const ZoteroContextPane = Zotero.getMainWindow().ZoteroContextPane;

  const colors = popup.querySelector(".colors") as HTMLDivElement;
  colors.style.width = "100%";
  colors.style.justifyContent = "space-evenly";

  const keepSize = getPref("keepPopupSize") as boolean;

  const makeId = (type: string) =>
    `${config.addonRef}-${reader._instanceID}-${type}`;
  const onTextAreaCopy = getOnTextAreaCopy(popup, makeId("text"));

  const hidePopupTextarea = getPref("enableHidePopupTextarea") as boolean;
  ensureTTSSubscribed();
  const initialVoice = getSelectedVoice();
  const initialRate = getSelectedRate();
  const initialShowTTS = hasReadableText(
    annotation?.text || addon.data.translate.selectedText,
  );
  append(
    ztoolkit.UI.createElement(doc, "fragment", {
      children: [
        {
          tag: "div",
          id: makeId("audiobox"),
          classList: [`${config.addonRef}-readerpopup`],
          styles: {
            display: "flex",
            width: "calc(100% - 4px)",
            marginLeft: "2px",
            justifyContent: "space-evenly",
          },
          ignoreIfExists: true,
        },
        {
          tag: "button",
          namespace: "html",
          id: makeId("translate"),
          classList: [
            "toolbar-button",
            "wide-button",
            `${config.addonRef}-readerpopup`,
          ],
          properties: {
            innerHTML: `${SVGIcon}${getString("readerpopup-translate-label")}`,
            hidden: getPref("enableAuto"),
          },
          listeners: [
            {
              type: "click",
              listener: (ev: Event) => {
                addon.hooks.onTranslate({
                  noCheckZoteroItemLanguage: true,
                  noCache: true,
                });
                const button = ev.target as HTMLDivElement;
                button.hidden = true;
                (
                  button.ownerDocument.querySelector(
                    `#${makeId("text")}`,
                  ) as HTMLTextAreaElement
                ).hidden = hidePopupTextarea;
              },
            },
          ],
          ignoreIfExists: true,
        },
        {
          tag: "div",
          id: makeId("ttsbar"),
          classList: [`${config.addonRef}-readerpopup`],
          styles: {
            display: initialShowTTS ? "flex" : "none",
            alignItems: "center",
            gap: "4px",
            width: "calc(100% - 4px)",
            margin: "4px 2px 2px",
          },
          ignoreIfExists: true,
          children: [
            {
              tag: "button",
              namespace: "html",
              id: makeId("tts-play"),
              classList: ["toolbar-button", "wide-button"],
              attributes: {
                tabindex: "-1",
                title: "朗读所选文本（自动中英文神经语音）",
              },
              styles: {
                flex: "1 1 auto",
                margin: "0",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              },
              properties: {
                innerHTML: `${SPEAKER_ICON_SVG}Read`,
              },
              listeners: [
                {
                  type: "click",
                  listener: (ev: Event) => {
                    ev.stopPropagation();
                    const text =
                      getLastTranslateTask({ type: "text" })?.raw ||
                      addon.data.translate.selectedText ||
                      annotation?.text ||
                      "";
                    void toggleSpeakText(text, {
                      category: isSingleWordText(text) ? "word" : "sentence",
                    });
                  },
                },
              ],
            },
            {
              tag: "button",
              namespace: "html",
              id: makeId("tts-voice"),
              classList: ["toolbar-button"],
              attributes: {
                tabindex: "-1",
                title: `Voice: ${initialVoice.label} (click to switch)`,
              },
              styles: {
                minWidth: "36px",
                padding: "0 6px",
                fontSize: "11px",
                fontWeight: "500",
                margin: "0",
              },
              properties: {
                textContent: initialVoice.shortLabel,
              },
              listeners: [
                {
                  type: "click",
                  listener: (ev: Event) => {
                    ev.stopPropagation();
                    cycleSelectedVoice();
                    refreshPopupTTSButtons(popup);
                    if (getTTSState().status !== "idle") {
                      const text =
                        getLastTranslateTask({ type: "text" })?.raw ||
                        addon.data.translate.selectedText ||
                        annotation?.text ||
                        "";
                      void toggleSpeakText(text, {
                        forceRestart: true,
                        category: isSingleWordText(text) ? "word" : "sentence",
                      });
                    }
                  },
                },
              ],
            },
            {
              tag: "button",
              namespace: "html",
              id: makeId("tts-rate"),
              classList: ["toolbar-button"],
              attributes: {
                tabindex: "-1",
                title: `Speed: ${initialRate}x (click to switch)`,
              },
              styles: {
                minWidth: "38px",
                padding: "0 5px",
                fontSize: "11px",
                margin: "0",
              },
              properties: {
                textContent: `${initialRate.toFixed(initialRate === 1 ? 1 : 2)}x`,
              },
              listeners: [
                {
                  type: "click",
                  listener: (ev: Event) => {
                    ev.stopPropagation();
                    cycleSelectedRate();
                    refreshPopupTTSButtons(popup);
                  },
                },
              ],
            },
          ],
        },
        {
          tag: "textarea",
          id: makeId("text"),
          attributes: {
            rows: "3",
            columns: "10",
          },
          classList: [
            `${config.addonRef}-popup-textarea`,
            `${config.addonRef}-readerpopup`,
          ],
          styles: {
            fontSize: `${getPref("fontSize")}px`,
            fontFamily: "inherit",
            lineHeight: `${
              Number(getPref("lineHeight")) * Number(getPref("fontSize"))
            }px`,
            width: keepSize ? `${getPref("popupWidth")}px` : "-moz-available",
            // Minimum width to prevent the textarea from being smaller than the popup
            minWidth: "184px",
            height: `${Math.max(
              keepSize ? Number(getPref("popupHeight")) : 30,
            )}px`,
            marginInline: "2px",
            border: "none",
            background: "var(--color-sidepane)",
            borderRadius: "6px",
            padding: "5px",
          },
          properties: {
            onpointerup: (e: Event) => e.stopPropagation(),
            ondragstart: (e: Event) => e.stopPropagation(),
            spellcheck: false,
            value: addon.data.translate.selectedText,
          },
          ignoreIfExists: true,
          listeners: [
            {
              type: "mousedown",
              listener: (_ev) => {
                _ev.target?.addEventListener(
                  "mousemove",
                  onTextAreaResize as (ev: Event) => void,
                );
              },
            },
            {
              type: "mouseup",
              listener: (_ev) => {
                _ev.target?.removeEventListener(
                  "mousemove",
                  onTextAreaResize as (ev: Event) => void,
                );
              },
            },
            {
              type: "keydown",
              listener: onTextAreaCopy as (ev: Event) => void,
            },
            {
              type: "dblclick",
              listener: (_ev) => {
                const textarea = popup.querySelector(
                  `#${makeId("text")}`,
                ) as HTMLTextAreaElement;
                textarea.selectionStart = 0;
                textarea.selectionEnd = textarea.value.length;
                const text = textarea.value.slice(
                  textarea.selectionStart,
                  textarea.selectionEnd,
                );
                new ztoolkit.Clipboard().addText(text, "text/plain").copy();
                new ztoolkit.ProgressWindow("Copied to Clipboard")
                  .createLine({
                    text: slice(text, 50),
                    progress: 100,
                    type: "default",
                  })
                  .show();
              },
            },
          ],
        },
        {
          tag: "button",
          namespace: "html",
          id: makeId("addtonote"),
          classList: [
            "toolbar-button",
            "wide-button",
            `${config.addonRef}-readerpopup`,
          ],
          styles: {
            marginTop: "8px",
          },
          properties: {
            innerHTML: `${SVGIcon}${getString("readerpopup-addToNote-label")}`,
          },
          ignoreIfExists: true,
          listeners: [
            {
              type: "click",
              listener: async (ev) => {
                const noteEditor =
                  ZoteroContextPane && ZoteroContextPane.activeEditor;
                if (!noteEditor) {
                  return;
                }
                const editorInstance = noteEditor.getCurrentInstance();
                if (!editorInstance) {
                  return;
                }
                const task = addTranslateTask(
                  addon.data.translate.selectedText,
                  reader.itemID,
                  "addtonote",
                );
                if (!task) {
                  return;
                }
                await addon.hooks.onTranslate(task, {
                  noCheckZoteroItemLanguage: true,
                  noDisplay: true,
                });
                if (task.status !== "success") {
                  return;
                }
                const replaceMode = getPref("enableNoteReplaceMode") as boolean;
                if (replaceMode) {
                  annotation.text = task.result;
                } else {
                  annotation.comment = task.result;
                }
                // @ts-ignore should be fixed in the zotero-types
                reader._addToNote([annotation]);
              },
            },
          ],
        },
      ],
    }),
  );
}

function onTextAreaResize(ev: MouseEvent) {
  if (getPref("keepPopupSize")) {
    const textarea = ev.target as HTMLTextAreaElement;
    setPref("popupWidth", textarea.offsetWidth);
    setPref("popupHeight", textarea.offsetHeight);
  }
}

function getOnTextAreaCopy(selectionMenu: HTMLElement, targetId: string) {
  return (ev: KeyboardEvent) => {
    const textarea = selectionMenu.querySelector(
      `#${targetId}`,
    ) as HTMLTextAreaElement;
    const isMod = ev.ctrlKey || ev.metaKey;
    if (ev.key === "c" && isMod) {
      ztoolkit.getGlobal("setTimeout")(() => {
        new ztoolkit.Clipboard()
          .addText(
            textarea.value.slice(
              textarea.selectionStart,
              textarea.selectionEnd,
            ),
            "text/plain",
          )
          .copy();
      }, 10);
      ev.stopPropagation();
    } else if (ev.key === "a" && isMod) {
      textarea.selectionStart = 0;
      textarea.selectionEnd = textarea.value.length;
      ev.stopPropagation();
    } else if (ev.key === "x" && isMod) {
      new ztoolkit.Clipboard()
        .addText(
          textarea.value.slice(textarea.selectionStart, textarea.selectionEnd),
          "text/plain",
        )
        .copy();
      textarea.value = `${textarea.value.slice(
        0,
        textarea.selectionStart,
      )}${textarea.value.slice(textarea.selectionEnd)}`;
      ev.stopPropagation();
    }
  };
}

function updatePopupSize(
  selectionMenu: HTMLDivElement,
  textarea: HTMLTextAreaElement,
  resetSize: boolean = true,
): void {
  const keepSize = getPref("keepPopupSize") as boolean;
  if (keepSize) {
    return;
  }
  if (resetSize) {
    textarea.style.width = "-moz-available";
    textarea.style.height = "30px";
  }
  const viewer = selectionMenu.ownerDocument.body;
  // Get current H & W
  const textHeight = textarea.scrollHeight;
  const textWidth = textarea.scrollWidth;
  const newWidth = textWidth + 20;
  // Check until H/W<0.75 and don't overflow viewer border
  if (
    textHeight / textWidth > 0.75 &&
    selectionMenu.offsetLeft + newWidth < viewer.offsetWidth
  ) {
    // Update width
    textarea.style.width = `${newWidth}px`;
    updatePopupSize(selectionMenu, textarea, false);
    return;
  }
  // Update height
  textarea.style.height = `${textHeight + 3}px`;
}
