"use strict";
const { ACTIONS, message } = require("../../core/messages.js");
const { appkitBridge, MODAL_UNAVAILABLE } = require("./objc-bridge.js");
const { FIRST_STRONG_ISOLATE, POP_DIRECTIONAL_ISOLATE } = require("../../core/display-path.js");

const DETAIL_HEIGHT = 140;
const DETAIL_WIDTH = 470;
const FIRST_BUTTON = 1000;
const TEXT_HEIGHT = 1000000;
const WIDTH_SIZABLE = 2;

/** Full, selectable content in a fixed region; no arbitrary path goes in fixed alert text. */
function makeDetails(ns, text, rect) {
    const scroll = ns.NSScrollView.alloc.initWithFrame(ns.NSMakeRect(rect.left, rect.bottom, rect.width, rect.height));
    scroll.hasVerticalScroller = true;
    scroll.autohidesScrollers = false;
    const size = scroll.contentSize;
    const content = ns.NSTextView.alloc.initWithFrame(ns.NSMakeRect(0, 0, size.width, size.height));
    Object.assign(content, { editable: false, selectable: true, richText: false, drawsBackground: false,
        font: ns.NSFont.systemFontOfSize(ns.NSFont.systemFontSize), textColor: ns.NSColor.labelColor,
        verticallyResizable: true, horizontallyResizable: false, autoresizingMask: WIDTH_SIZABLE, maxSize: ns.NSMakeSize(size.width, TEXT_HEIGHT) });
    Object.assign(content.textContainer, { containerSize: ns.NSMakeSize(size.width, TEXT_HEIGHT), widthTracksTextView: true });
    content.string = text;
    content.setAccessibilityLabel(message("finderFullDetails"));
    scroll.documentView = content;
    return scroll;
}

const DETAIL_COLUMNS = 78;
const DETAIL_LINES = 14;
const SPLIT_PAIR_LENGTH = 2;
const graphemes = new Intl.Segmenter("en-US");

function detailLines(line) {
    const wrapped = [];
    const tokens = line.split(/(?<escape>\\+u\{[0-9a-f]+\})/gu).flatMap((part, index) => index % SPLIT_PAIR_LENGTH
        ? [part] : Array.from(graphemes.segment(part), ({ segment }) => segment));
    let segment = "";
    let width = 0;
    let isolated = false;
    for (const token of tokens) {
        if (token === FIRST_STRONG_ISOLATE || token === POP_DIRECTIONAL_ISOLATE) {
            isolated = token === FIRST_STRONG_ISOLATE;
        } else {
            if (width && width + token.length > DETAIL_COLUMNS) {
                wrapped.push(isolated ? segment + POP_DIRECTIONAL_ISOLATE : segment);
                segment = isolated ? FIRST_STRONG_ISOLATE : "";
                width = 0;
            }
            width += token.length;
        }
        segment += token;
    }
    return [...wrapped, segment];
}

function detailPages(text) {
    const lines = String(text).split("\n").flatMap(detailLines);
    const pages = [];
    for (let offset = 0; offset < lines.length; offset += DETAIL_LINES) {
        pages.push(lines.slice(offset, offset + DETAIL_LINES).join("\n"));
    }
    return pages;
}

function showDetailPages(app, spec) {
    const pages = detailPages(spec.fallbackDetail ?? (spec.detail || spec.summary));
    const enabled = spec.buttons.filter((button) => !spec.disabledButtons?.includes(button));
    for (const [index, page] of pages.entries()) {
        const action = index === pages.length - 1 ? enabled[0] : ACTIONS.next;
        const optional = index === pages.length - 1 ? enabled.slice(1) : enabled.slice(-1).filter((button) => button !== enabled[0]);
        const buttons = [...optional, action];
        const response = app.displayDialog(page, { withTitle: spec.title, buttons,
            defaultButton: action, ...(buttons.includes(ACTIONS.cancel) ? { cancelButton: ACTIONS.cancel } : {}) });
        if (response.buttonReturned !== action) { return spec.buttons.indexOf(response.buttonReturned); }
    }
    return 0;
}

function detailsAlert(ns, spec) {
    const alert = ns.NSAlert.alloc.init;
    alert.messageText = spec.title;
    alert.informativeText = spec.summary;
    const scrolls = [];
    if (spec.detail?.trim()) {
        const view = makeDetails(ns, spec.detail, { left: 0, bottom: 0, width: DETAIL_WIDTH, height: DETAIL_HEIGHT });
        alert.accessoryView = view;
        scrolls.push(view);
    }
    for (const button of spec.buttons) {
        const control = alert.addButtonWithTitle(button);
        if (spec.disabledButtons?.includes(button)) { control.enabled = false; }
    }
    return { alert, scrolls };
}

function layoutDetails(ns, alert, scrolls) {
    // AppKit may change the accessory's clip geometry during alert layout.
    // Reset both selection visibility and clip position after that layout.
    // eslint-disable-next-line no-unused-expressions -- zero-argument ObjC methods
    alert.layout;
    // eslint-disable-next-line no-unused-expressions -- zero-argument ObjC method
    alert.window.contentView.layoutSubtreeIfNeeded;
    for (const details of scrolls) {
        details.documentView.scrollRangeToVisible(ns.NSMakeRange(0, 0));
        details.contentView.scrollToPoint(ns.NSMakePoint(0, 0));
        details.reflectScrolledClipView(details.contentView);
    }
}

function runDetailsModal(bridge, alert, scrolls) {
    const { ns, objc } = bridge;
    layoutDetails(ns, alert, scrolls);
    const { window } = alert;
    const center = ns.NSNotificationCenter.defaultCenter;
    // Keep the native block alive through modal return, including after its
    // one-shot registration has been removed. Its flags (modal, busy,
    // attempted) are unset until they happen.
    const lifetime = {};
    lifetime.callback = objc.block(["void", ["id"]], () => {
        // JXA native getters can pump another window-update notification.
        // Every guard here must stay pure JavaScript until busy is set.
        if (!lifetime.modal || lifetime.busy || lifetime.attempted) { return; }
        lifetime.busy = true;
        try {
            if (!window.visible) { return; }
            lifetime.attempted = true;
            center.removeObserver(lifetime.token);
            layoutDetails(ns, alert, scrolls);
        } catch (error) {
            lifetime.attempted = true;
            lifetime.failure = error;
            try {
                // eslint-disable-next-line no-unused-expressions -- native zero-argument method
                ns.NSApplication.sharedApplication.abortModal;
            } catch {
                // Nothing more can end the modal from here; the layout fault is reported when it returns.
            }
        } finally { lifetime.busy = false; }
    });
    // Removing an observer twice is harmless, so teardown does not ask whether the update already did.
    lifetime.token = center.addObserverForNameObjectQueueUsingBlock(ns.NSWindowDidUpdateNotification, window, ns(), lifetime.callback);
    try {
        lifetime.modal = true;
        const response = Number(alert.runModal);
        if (lifetime.failure) { throw lifetime.failure; }
        return response;
    } finally {
        lifetime.modal = false;
        center.removeObserver(lifetime.token);
        lifetime.callback = null;
    }
}

function showDetails(app, spec, bridge = appkitBridge(globalThis.ObjC, globalThis.$)) {
    if (!bridge) { return showDetailPages(app, spec); }
    const { alert, scrolls } = detailsAlert(bridge.ns, spec);
    const response = runDetailsModal(bridge, alert, scrolls);
    return response === MODAL_UNAVAILABLE ? showDetailPages(app, spec) : response - FIRST_BUTTON;
}
module.exports = { makeDetails, detailsAlert, layoutDetails, runDetailsModal, showDetails, DETAIL_HEIGHT };
