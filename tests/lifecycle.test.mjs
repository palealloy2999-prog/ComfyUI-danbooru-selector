import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { categoryGroups } from "../web/categories.js";
import test from "node:test";
import { readState, itemKey, formatPrompt, searchItems, DEFAULT_STATE } from "../web/format.js";

class Element {
    constructor(tag, className = "") {
        this.tagName = tag;
        this.className = className;
        this.children = [];
        this.dataset = {};
        this.value = "";
        this.textContent = "";
        this.listeners = new Map();
    }
    append(...items) {
        for (const item of items) { item.parent = this; this.children.push(item); }
    }
    replaceChildren(...items) { this.children = []; this.append(...items); }
    get firstChild() { return this.children[0]; }
    setAttribute(name, value) { this[name] = value; }
    addEventListener(type, callback, options = {}) {
        const listeners = this.listeners.get(type) || [];
        listeners.push(callback);
        this.listeners.set(type, listeners);
        options.signal?.addEventListener("abort", () => {
            this.listeners.set(type, this.listeners.get(type).filter(value => value !== callback));
        }, { once: true });
    }
    emit(type, target = this, extra = {}) {
        for (const callback of this.listeners.get(type) || []) callback({ target, stopPropagation() {}, preventDefault() {}, ...extra });
    }
    closest(selector) {
        if (this.className.split(" ").includes(selector.slice(1))) return this;
        return this.parent?.closest(selector);
    }
    querySelectorAll(selector) {
        const matches = [];
        for (const child of this.children) {
            if (selector === "input[type=checkbox]" && child.tagName === "input" && child.type === "checkbox") matches.push(child);
            if (selector.startsWith(".") && child.className?.split(" ").includes(selector.slice(1))) matches.push(child);
            if (child.querySelectorAll) matches.push(...child.querySelectorAll(selector));
        }
        return matches;
    }
}

const catalog = [{
    id: "json/eyes", name: "目", source: "json",
    sections: [{ name: "色", items: [
        { tag: "blue_eyes", label: "青い目", literal: false, target: null, link: "https://danbooru.donmai.us/wiki_pages/blue_eyes" },
        { tag: "green_eyes", label: "緑の目", literal: false, target: null },
    ] }],
}];
const source = fs.readFileSync(new URL("../web/selector.js", import.meta.url), "utf8")
    .replace(/^import .*;$/gm, "")
    .replaceAll("import.meta.url", JSON.stringify(new URL("../web/selector.js", import.meta.url).href));

function environment(fetcher, timers = { setTimeout, clearTimeout }) {
    let extension, fetchCalls = 0;
    const document = {
        createElement: tag => new Element(tag),
        createTextNode: text => ({ textContent: text }),
        head: new Element("head"),
    };
    vm.runInNewContext(source, {
        document, URL, AbortController, ...timers,
        navigator: { clipboard: { writeText: async () => {} } },
        app: { registerExtension: value => { extension = value; } },
        api: { fetchApi: path => { assert.equal(path, "/danbooru-selector/catalog"); fetchCalls++; return fetcher ? fetcher() : Promise.resolve({ ok: true, json: async () => catalog }); } },
        readState, itemKey, formatPrompt, searchItems, categoryGroups,
    });
    function createNode() {
        const node = {
            comfyClass: "PalealloyDanbooruSelector",
            widgets: [{ name: "state", value: JSON.stringify(DEFAULT_STATE) }],
            graph: { before: 0, after: 0, changes: 0,
                beforeChange() { this.before++; },
                afterChange() { this.after++; },
                change() { this.changes++; },
            },
            setDirtyCanvas() {},
            addDOMWidget(name, type, root, options) {
                this.root = root;
                const display = { name, type, options };
                this.widgets.push(display);
                return display;
            },
        };
        extension.nodeCreated(node);
        return node;
    }
    return { createNode, fetchCalls: () => fetchCalls };
}
const settle = () => new Promise(resolve => setImmediate(resolve));
const find = (node, className) => node.root.querySelectorAll("." + className)[0];

test("node selection is isolated and catalog requests are shared", async () => {
    const env = environment();
    const a = env.createNode(), b = env.createNode();
    await settle();
    const input = find(a, "dss-list").querySelectorAll("input[type=checkbox]")[0];
    input.checked = true;
    find(a, "dss-list").emit("change", input);
    assert.equal(readState(a.widgets[0].value).selected[0].tag, "blue_eyes");
    assert.equal(readState(b.widgets[0].value).selected.length, 0);
    assert.equal(find(a, "dss-preview").value, "blue eyes");
    assert.equal(a.graph.before, 1);
    assert.equal(a.graph.after, 1);
    assert.equal(env.fetchCalls(), 1);
});

test("workflow restore is passive and display adds no serialized value", async () => {
    const env = environment();
    const node = env.createNode();
    await settle();
    const saved = JSON.stringify({ ...DEFAULT_STATE, selected: [{ tag: "green_eyes", label: "緑の目" }] });
    node.widgets[0].value = saved;
    node.onConfigure({});
    node.onConfigure({});
    assert.equal(find(node, "dss-preview").value, "green eyes");
    assert.equal(find(node, "dss-list").querySelectorAll("input[type=checkbox]")[1].checked, true);
    assert.equal(node.widgets.filter(widget => widget.serialize !== false).length, 1);
    assert.equal(node.widgets[0].value, saved);
    assert.equal(node.graph.before, 0);
    assert.equal(node.graph.after, 0);
});

test("chip removal and empty clear do not add spurious history", async () => {
    const node = environment().createNode();
    await settle();
    find(node, "dss-clear").emit("click");
    assert.equal(node.graph.before, 0);
    const input = find(node, "dss-list").querySelectorAll("input[type=checkbox]")[0];
    input.checked = true;
    find(node, "dss-list").emit("change", input);
    find(node, "dss-chosen").emit("click", find(node, "dss-chip"));
    assert.equal(readState(node.widgets[0].value).selected.length, 0);
    assert.equal(node.graph.before, 2);
    assert.equal(node.graph.after, 2);
});

test("removal disposes events and ignores a late catalog response", async () => {
    let finish;
    const response = new Promise(resolve => { finish = resolve; });
    const node = environment(() => response).createNode();
    node.onRemoved();
    finish({ ok: true, json: async () => catalog });
    await settle();
    assert.equal(find(node, "dss-list").children.length, 0);
    assert.equal(find(node, "dss-clear").listeners.get("click").length, 0);
});

test("existing workflow state is preserved on parse error", async () => {
    const node = environment().createNode();
    await settle();
    node.widgets[0].value = '{"version":99}';
    node.onConfigure({});
    find(node, "dss-clear").emit("click");
    assert.equal(node.widgets[0].value, '{"version":99}');
    assert.equal(node.graph.before, 0);
    assert.equal(find(node, "dss-preview").value, "");
});

test("Danbooru link is outside the selection label and leaves selection unchanged", async () => {
    const node = environment().createNode();
    await settle();
    const row = find(node, "dss-tag");
    const link = find(node, "dss-tag-link");
    const toggle = find(node, "dss-tag-toggle");
    assert.equal(link.tagName, "a");
    assert.equal(link.href, "https://danbooru.donmai.us/wiki_pages/blue_eyes");
    assert.equal(link.target, "_blank");
    assert.equal(link.rel, "noopener noreferrer");
    assert.equal(link.parent, row);
    assert.equal(toggle.parent, row);
    assert.equal(link.closest(".dss-tag-toggle"), undefined);
    assert.ok(toggle.title.includes("blue_eyes"));
    const tagText = find(node, "dss-tag-text");
    assert.equal(tagText.children.length, 1);
    assert.equal(tagText.firstChild.textContent, "青い目");
    const before = node.widgets[0].value;
    find(node, "dss-list").emit("click", link);
    assert.equal(node.widgets[0].value, before);
    assert.equal(node.graph.before, 0);
    const input = toggle.querySelectorAll("input[type=checkbox]")[0];
    input.checked = true;
    find(node, "dss-list").emit("change", input);
    find(node, "dss-list").emit("click", link);
    assert.equal(readState(node.widgets[0].value).selected.length, 1);
    assert.equal(node.graph.before, 1);
});

test("entries without a URL have no link icon or placeholder", async () => {
    const node = environment().createNode();
    await settle();
    const rows = node.root.querySelectorAll(".dss-tag");
    assert.equal(node.root.querySelectorAll(".dss-tag-link").length, 1);
    assert.equal(rows[1].children.length, 1);
    assert.equal(rows[1].firstChild.className, "dss-tag-toggle");
});


test("category hierarchy renders in one select without changing persisted state", async () => {
    const data = [{ ...catalog[0], navigation: [{ path: ["体", "顔"], order: 0 }] }];
    const env = environment(() => Promise.resolve({ ok: true, json: async () => data }));
    const node = env.createNode();
    const before = node.widgets[0].value;
    await settle();
    const filters = find(node, "dss-filters");
    assert.equal(filters.children.length, 2); // One category select and the existing section select.
    const select = filters.children[0];
    assert.equal(select.tagName, "select");
    assert.equal(select.children[1].tagName, "optgroup");
    assert.equal(select.children[1].label, "体");
    const option = select.children[1].children[0];
    assert.equal(option.value, "json/eyes");
    assert.equal(option.textContent, "顔 › " + catalog[0].name);
    select.value = option.value;
    select.emit("change");
    assert.equal(node.widgets[0].value, before);
    assert.equal(find(node, "dss-list").children.length, 2);
    node.onRemoved();
});


function independentSearchEnvironment() {
    const data = [...catalog, {
        id: "custom/hair", name: "髪", source: "custom", sections: [
            { name: "色", items: [{ tag: "blue_hair", label: "青い髪", literal: true, target: null }] },
            { name: "形", items: [{ tag: "long_hair", label: "長い髪", literal: true, target: null }] },
        ],
    }, {
        id: "json/navigation", name: "案内", source: "json", sections: [
            { name: "リンク", items: [{ tag: "tag_group:eyes", label: "目へ", target: "json/eyes" }] },
        ],
    }];
    const pending = new Map();
    let timerId = 0;
    const env = environment(() => Promise.resolve({ ok: true, json: async () => data }), {
        setTimeout(callback) { pending.set(++timerId, callback); return timerId; },
        clearTimeout(id) { pending.delete(id); },
    });
    const node = env.createNode();
    const [category, section] = find(node, "dss-filters").children;
    return {
        node, category, section, search: find(node, "dss-search"),
        flush() {
            const callbacks = [...pending.values()];
            pending.clear();
            for (const callback of callbacks) callback();
        },
        tags() { return find(node, "dss-list").querySelectorAll("input[type=checkbox]").map(input => input.dataset.key); },
    };
}

test("search covers all categories and sections; dropdowns ignore retained keywords", async () => {
    const ui = independentSearchEnvironment();
    await settle();
    const before = ui.node.widgets[0].value;
    ui.category.value = "json/eyes";
    ui.category.emit("change");
    ui.section.value = "色";
    ui.section.emit("change");
    ui.search.value = "blue";
    ui.search.emit("input");
    ui.flush();
    assert.equal(ui.tags().length, 2); // One normal tag and one custom preset.
    assert.ok(ui.tags().some(key => key.includes("blue_hair")));
    assert.equal(ui.category.value, "json/eyes");
    assert.equal(ui.section.value, "色");
    ui.category.value = "custom/hair";
    ui.category.emit("change");
    assert.equal(ui.tags().length, 2);
    assert.ok(ui.tags().some(key => key.includes("long_hair")));
    assert.equal(ui.search.value, "blue");
    ui.section.value = "形";
    ui.section.emit("change");
    assert.equal(ui.tags().length, 1);
    assert.ok(ui.tags()[0].includes("long_hair"));
    ui.search.emit("keydown", ui.search, { key: "Enter" });
    assert.equal(ui.tags().length, 2);
    ui.search.value = "";
    ui.search.emit("input");
    ui.flush();
    assert.equal(ui.tags().length, 4); // Empty search returns every selectable tag.
    assert.equal(ui.section.value, "形");
    assert.equal(ui.node.widgets[0].value, before);
    assert.equal(ui.node.graph.before, 0);
    ui.node.onRemoved();
});

test("later dropdown input cancels pending search; group navigation also ignores keywords", async () => {
    const ui = independentSearchEnvironment();
    await settle();
    ui.search.value = "no-such-tag";
    ui.search.emit("input");
    ui.category.value = "json/eyes";
    ui.category.emit("change");
    ui.flush();
    assert.equal(ui.tags().length, 2);
    ui.search.emit("input");
    ui.flush();
    assert.equal(ui.tags().length, 0);
    ui.search.value = "blue";
    ui.search.emit("input");
    ui.section.value = "色";
    ui.section.emit("change");
    ui.flush();
    assert.equal(ui.tags().length, 2);
    assert.ok(ui.tags().some(key => key.includes("green_eyes")));
    ui.category.value = "json/navigation";
    ui.category.emit("change");
    const button = find(ui.node, "dss-group");
    find(ui.node, "dss-list").emit("click", button);
    assert.equal(ui.category.value, "json/eyes");
    assert.equal(ui.search.value, "blue");
    assert.equal(ui.tags().length, 2);
    ui.node.onRemoved();
});


test("focusing populated search restores global results; empty focus keeps category results", async () => {
    const ui = independentSearchEnvironment();
    await settle();
    const before = ui.node.widgets[0].value;
    ui.search.value = "blue";
    ui.category.value = "json/eyes";
    ui.category.emit("change");
    assert.ok(ui.tags().some(key => key.includes("green_eyes")));
    ui.search.emit("focus");
    assert.equal(ui.tags().length, 2);
    assert.ok(ui.tags().some(key => key.includes("blue_hair")));
    assert.ok(!ui.tags().some(key => key.includes("green_eyes")));
    assert.equal(ui.category.value, "json/eyes");
    ui.category.emit("change");
    ui.search.value = "";
    ui.search.emit("focus");
    assert.equal(ui.tags().length, 2);
    assert.ok(ui.tags().some(key => key.includes("green_eyes")));
    ui.search.value = "   ";
    ui.search.emit("focus");
    assert.ok(ui.tags().some(key => key.includes("green_eyes")));
    assert.equal(ui.node.widgets[0].value, before);
    assert.equal(ui.node.graph.before, 0);
    ui.node.onRemoved();
});
