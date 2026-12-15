"use strict";

const app = document.querySelector("#app");
const config = window.SHOP_CONFIG;
const pageUrl = new URL(window.location.href);
const appBase = new URL(".", document.baseURI);
const workspaceHome = escapeHtml(appBase.pathname);
const requestedStore = pageUrl.pathname.startsWith("/s/")
  ? pageUrl.pathname.slice(3).replace(/\/$/, "") : pageUrl.searchParams.get("store");
const storeSlug = /^[a-z0-9]+(-[a-z0-9]+)*$/.test(requestedStore || "") && requestedStore.length <= 63
  ? requestedStore : null;
const configured = Boolean(config?.url && config?.publishableKey);
let db;
try {
  if (configured) db = window.supabase.createClient(config.url, config.publishableKey);
} catch {
  // The sign-in screen displays the configuration error.
}

const types = {
  text: "Text box", plate: "Vehicle registration", textarea: "Long text",
  select: "Dropdown", list: "Multi-select list", number: "Number",
  date: "Date", checkbox: "Checkbox", attachment: "File attachment", label: "Display label"
};
const attachmentBucket = "submission-attachments";
const uploadedFiles = new WeakMap();
const tabs = { overview: "Overview", submit: "Submit form", templates: "Templates", history: "Submission history", profile: "Profile" };
const icons = { overview: "▦", submit: "⊕", templates: "▤", history: "◷" };
const formatter = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Europe/London"
});
const dateInputFormatter = new Intl.DateTimeFormat("en-GB", {
  year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Europe/London"
});
const PAGE_SIZE = 20;

function todayForDateInput(now = new Date()) {
  const { year, month, day } = Object.fromEntries(dateInputFormatter.formatToParts(now)
    .map(({ type, value }) => [type, value]));
  return year + "-" + month + "-" + day;
}

let user;
let membership;
let store;
let storeName = "Workspace";
let templates = [];
let tab = "overview";
let selectedTemplate;
let historyFilter = "";
let historyPage = 0;
let historyMessage = "";
let draft = [];
let draftName = "";
let editingTemplate;
let viewVersion = 0;

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]
  ));
}

function brand() {
  return '<div class="brand"><span class="brand-mark" aria-hidden="true">' +
    escapeHtml(Array.from(storeName)[0].toUpperCase()) + '</span><span class="brand-label"><span class="brand-name">' +
    escapeHtml(storeName) + '</span></span></div>';
}

function updateStoreBrand(name) {
  storeName = name;
  document.title = name + " | Workspace";
  const label = app.querySelector(".brand-name");
  if (label) label.textContent = name;
  const mark = app.querySelector(".brand-mark");
  if (mark) mark.textContent = Array.from(name)[0].toUpperCase();
}

function storeLink(slug) {
  return appBase.pathname + "?store=" + encodeURIComponent(slug);
}

function applyWorkspaceBrand(workspace) {
  updateStoreBrand(workspace.store_name);
  const current = new URL(window.location.href);
  if (current.pathname === appBase.pathname || current.pathname === appBase.pathname + "index.html") {
    if (current.searchParams.get("store") === workspace.slug) return;
    current.searchParams.set("store", workspace.slug);
    window.history.replaceState(null, "", current);
  } else if (current.pathname.startsWith("/s/") && current.pathname.slice(3) !== workspace.slug) {
    current.pathname = "/s/" + workspace.slug;
    window.history.replaceState(null, "", current);
  }
}

function showMessage(node, message, kind = "error") {
  node.textContent = message;
  node.dataset.kind = kind;
  node.hidden = !message;
}

async function perform(form, action, onSuccess) {
  const button = form.querySelector('[type="submit"]');
  const notice = form.querySelector(".notice:not([data-field-status])");
  button.disabled = true;
  showMessage(notice, "");
  try {
    const result = await action();
    if (form.isConnected) await onSuccess(result);
  } catch (error) {
    if (form.isConnected) showMessage(notice, error.message || "Something went wrong. Please retry.");
  } finally {
    button.disabled = false;
  }
}

function check(result) {
  if (result.error) throw result.error;
  return result.data;
}

function login() {
  app.innerHTML = '<main class="login auth-shell"><section class="login-brand">' + brand() +
    '<div class="auth-art" aria-hidden="true"><div class="auth-orbit"></div><div class="auth-sheet auth-sheet-back"></div>' +
    '<div class="auth-sheet auth-sheet-front"><i></i><i></i><i></i><span>✓</span></div></div></section>' +
    '<section class="login-card"><h1>Staff sign in</h1><p>Use your account to open the workspace.</p>' +
    '<form id="login"><label>Email<input name="email" type="email" autocomplete="username" required></label>' +
    '<label>Password<input name="password" type="password" autocomplete="current-password" required></label>' +
    '<div class="notice" role="status" hidden></div><div class="actions"><button type="submit" class="primary">Sign in</button>' +
    (storeSlug ? '<a href="' + workspaceHome + '">Use a different workspace</a>' : '') + '</div></form>' +
    '<div class="auth-secondary"><span>New staff member?</span> <button id="open-signup" type="button">Create account</button></div></section></main>';
  const form = document.querySelector("#login");
  if (!db) {
    showMessage(form.querySelector(".notice"), configured
      ? "Supabase could not start. Check the connection and configuration."
      : "Connect your Supabase project in dist/config.js to enable sign-in.");
    form.querySelector("button").disabled = true;
    app.querySelector("#open-signup").disabled = true;
    return;
  }
  app.querySelector("#open-signup").onclick = signUpView;
  form.onsubmit = event => {
    event.preventDefault();
    const { email, password } = Object.fromEntries(new FormData(form));
    perform(form, async () => check(await db.auth.signInWithPassword({ email: email.trim(), password })), () => {});
  };
}

function signUpView() {
  const card = app.querySelector(".login-card");
  card.innerHTML = heading("Create account", storeSlug
    ? "Use the single-use invitation code issued for your email address."
    : "Open your workspace’s sign-in link to create an account using an invitation code.") +
    (storeSlug ? '<form id="signup"><label>Display name<input name="name" autocomplete="name" maxlength="100" required></label>' +
      '<label>Email<input name="email" type="email" autocomplete="email" maxlength="254" required></label>' +
      '<label>Invitation code<input name="code" autocomplete="off" spellcheck="false" autocapitalize="off" maxlength="32" required></label>' +
      '<label>Password<input name="password" type="password" autocomplete="new-password" minlength="12" required>' +
      '<small>Use at least 12 characters.</small></label>' +
      '<label>Confirm password<input name="confirmation" type="password" autocomplete="new-password" required></label>' +
      '<div class="notice" role="status" hidden></div><button type="submit" class="primary">Create account</button></form>' : '') +
    '<div class="auth-secondary"><button id="back-to-login" type="button">Back to sign in</button></div>';
  card.querySelector("h1").focus();
  card.querySelector("#back-to-login").onclick = () => {
    login();
    app.querySelector('#login [name="email"]').focus();
  };
  const form = card.querySelector("#signup");
  if (!form) return;
  form.onsubmit = event => {
    event.preventDefault();
    const { name, email, code, password, confirmation } = Object.fromEntries(new FormData(form));
    if (password !== confirmation) {
      showMessage(form.querySelector(".notice"), "The passwords do not match.");
      return;
    }
    perform(form, async () => {
      const endpoint = new URL("/functions/v1/create-workspace-user", config.url);
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { apikey: config.publishableKey, "Content-Type": "application/json" },
        body: JSON.stringify({ slug: storeSlug, name: name.trim(), email: email.trim(), code: code.trim(), password })
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || response.status !== 201) {
        throw new Error(result?.message && response.status !== 404 && response.status !== 401
          ? result.message : "Account creation is temporarily unavailable. Contact your workspace administrator.");
      }
    }, () => {
      login();
      const signIn = app.querySelector("#login");
      signIn.elements.email.value = email.trim();
      showMessage(signIn.querySelector(".notice"), "Account created. Sign in with your new password.", "success");
      signIn.elements.password.focus();
    });
  };
}

async function brandedLogin(version) {
  if (requestedStore !== null && !storeSlug) {
    workspaceMessage("Workspace link not found", "Check the address or sign in to choose one of your workspaces.");
    return;
  }
  if (storeSlug) {
    app.innerHTML = '<main class="login"><section class="login-card"><p role="status">Opening the workspace sign-in…</p></section></main>';
    try {
      const workspace = check(await db.rpc("shop_resolve_store", { p_slug: storeSlug }));
      if (version !== viewVersion) return;
      if (!workspace) {
        workspaceMessage("Workspace link not found", "Check the address or sign in to choose one of your workspaces.");
        return;
      }
      applyWorkspaceBrand(workspace);
    } catch {
      if (version !== viewVersion) return;
      workspaceMessage("Sign-in unavailable", "The workspace name could not be loaded. Reload the page to try again.");
      return;
    }
  }
  if (version === viewVersion) login();
}

function workspaceMessage(title, description, stores = []) {
  app.innerHTML = '<main class="login"><section class="login-card">' + heading(title, description) +
    (stores.length ? '<ul class="store-list">' + stores.map(item => '<li><a class="store-link" href="' +
      escapeHtml(storeLink(item.slug)) + '">' + escapeHtml(item.store_name) + '</a></li>').join("") + '</ul>' : '') +
    '<div id="account-notice" class="notice" role="status" hidden></div><div class="actions">' +
    (requestedStore !== null ? '<a href="' + workspaceHome + '">' + (user ? 'Choose a workspace' : 'Go to sign in') + '</a>' : '') +
    (user ? '<button id="signout">Sign out</button>' : '') + '</div></section></main>';
  const signout = app.querySelector("#signout");
  if (signout) signout.onclick = event => signOut(event.currentTarget);
}

async function signOut(button) {
  button.disabled = true;
  try {
    check(await db.auth.signOut());
  } catch (error) {
    const notice = app.querySelector("#account-notice");
    if (notice) showMessage(notice, error.message);
    button.disabled = false;
  }
}

async function loadWorkspace() {
  const version = ++viewVersion;
  app.innerHTML = '<main class="login"><section class="login-card"><p role="status">Opening your workspace…</p></section></main>';
  try {
    const workspace = storeSlug ? check(await db.rpc("shop_resolve_store", { p_slug: storeSlug })) : undefined;
    if (version !== viewVersion) return;
    if (requestedStore !== null && !workspace) {
      workspaceMessage("Workspace link not found", "Check the address or choose another workspace.");
      return;
    }
    let storesQuery = db.from("shop_stores").select("id, slug, store_name").order("store_name").order("id");
    if (workspace) storesQuery = storesQuery.eq("slug", workspace.slug);
    const stores = check(await storesQuery);
    if (version !== viewVersion) return;
    if (requestedStore === null) {
      workspaceMessage(stores.length ? "Choose a workspace" : "No workspaces assigned", stores.length
        ? "Open a workspace you have access to." : "Ask your administrator to grant you workspace access.", stores);
      return;
    }
    const currentStore = storeSlug ? stores[0] : undefined;
    if (!currentStore) {
      workspaceMessage("Workspace access unavailable", "Your account does not have access to this workspace. Check your link or choose another workspace.");
      return;
    }
    const [staff, available] = await Promise.all([
      db.from("shop_staff").select("can_manage").eq("user_id", user.id).eq("store_id", currentStore.id).maybeSingle(),
      readTemplates(currentStore.id)
    ]);
    if (version !== viewVersion) return;
    const current = check(staff);
    if (!current) throw new Error("Your workspace membership could not be loaded.");
    store = currentStore;
    membership = current;
    templates = available;
    applyWorkspaceBrand(store);
    render();
  } catch (error) {
    if (version !== viewVersion) return;
    app.innerHTML = '<main class="login"><section class="login-card"><h1>Workspace access</h1><p role="status">' +
      escapeHtml(error.message) + '</p><div id="account-notice" class="notice" role="status" hidden></div>' +
      '<div class="actions"><a href="' + workspaceHome + '">Choose a workspace</a><button id="retry">Retry</button><button id="signout">Sign out</button></div></section></main>';
    app.querySelector("#retry").onclick = loadWorkspace;
    app.querySelector("#signout").onclick = event => signOut(event.currentTarget);
  }
}

async function readTemplates(storeId) {
  const rows = [];
  for (let offset = 0; ; offset += 100) {
    const page = check(await db.from("shop_templates").select("*").eq("store_id", storeId)
      .order("created_at", { ascending: false }).order("id").range(offset, offset + 99));
    rows.push(...page);
    if (page.length < 100) return rows;
  }
}

function navigate(next) {
  if (next === "history" && tab !== "history") historyPage = 0;
  tab = next;
  render();
  app.querySelector("h1")?.focus();
}

function renderWorkspaceNavigation() {
  const nav = app.querySelector("#workspace-nav");
  if (!nav) return;
  const shortcuts = templates.filter(item => item.show_in_navigation);
  const activeShortcut = tab === "submit" && shortcuts.some(item => item.id === selectedTemplate);
  nav.innerHTML = Object.entries(icons).map(([id, icon]) =>
    '<button data-tab="' + id + '"' + (id === tab && !activeShortcut ? ' aria-current="page"' : '') +
    '><span aria-hidden="true">' + icon + '</span>' + tabs[id] + '</button>').join("") +
    (shortcuts.length ? '<div class="form-shortcuts" role="group" aria-label="Form shortcuts">' +
      shortcuts.map(item => '<button data-shortcut="' + escapeHtml(item.id) + '"' +
        (activeShortcut && item.id === selectedTemplate ? ' aria-current="page"' : '') +
        '><span aria-hidden="true">▤</span>' + escapeHtml(item.name) + '</button>').join("") + '</div>' : '');
  nav.querySelectorAll("[data-tab]").forEach(button => {
    button.onclick = () => navigate(button.dataset.tab);
  });
  nav.querySelectorAll("[data-shortcut]").forEach(button => {
    button.onclick = () => {
      if (tab === "submit" && selectedTemplate === button.dataset.shortcut) return;
      selectedTemplate = button.dataset.shortcut;
      navigate("submit");
    };
  });
}

function render() {
  const version = ++viewVersion;
  app.innerHTML = '<div class="shell"><aside><div class="sidebar-header">' + brand() +
    '<button id="menu-toggle" type="button" aria-expanded="false" aria-controls="sidebar-content">Menu</button></div>' +
    '<div id="sidebar-content"><nav id="workspace-nav" aria-label="Workspace">' +
    '</nav><div class="account"><div class="account-name">' + escapeHtml(accountName()) + '</div>' +
    '<div class="account-role">' + (membership.can_manage ? "Manager" : "Staff") +
    '</div><div class="account-actions"><button data-tab="profile"' +
    (tab === "profile" ? ' aria-current="page"' : '') + '>Profile</button><button id="signout">Sign out</button></div>' +
    '<a class="switch-store" href="' + workspaceHome + '">Switch workspace</a>' +
    '<div id="account-notice" class="notice" role="status" hidden></div>' +
    '</div></div></aside><main class="workspace"><div id="view"></div></main></div>';
  const menu = app.querySelector("#menu-toggle");
  menu.onclick = () => menu.setAttribute("aria-expanded", String(menu.getAttribute("aria-expanded") !== "true"));
  menu.closest("aside").onkeydown = event => {
    if (event.key === "Escape" && menu.getAttribute("aria-expanded") === "true") {
      menu.setAttribute("aria-expanded", "false");
      menu.focus();
    }
  };
  renderWorkspaceNavigation();
  app.querySelector('[data-tab="profile"]').onclick = () => navigate("profile");
  app.querySelector("#signout").onclick = event => signOut(event.currentTarget);
  const view = app.querySelector("#view");
  const views = { overview, submit: submitView, templates: templatesView, history: historyView, profile: profileView };
  (async () => views[tab](view))().catch(error => {
    if (version !== viewVersion) return;
    view.innerHTML = heading(tabs[tab]) + '<div class="notice" data-kind="error" role="status">' +
      escapeHtml(error.message) + '</div><button id="retry-view">Retry</button>';
    view.querySelector("button").onclick = render;
  });
}

function heading(title, description = "") {
  return '<header class="page-header"><h1 tabindex="-1">' + escapeHtml(title) + '</h1>' +
    (description ? '<p>' + escapeHtml(description) + '</p>' : '') + '</header>';
}

function displayName() {
  const name = user?.user_metadata?.display_name;
  return typeof name === "string" ? name.trim() : "";
}

function accountName() {
  return displayName() || user?.email || "Staff account";
}

function updateAccountDisplay(nextUser) {
  if (!nextUser || nextUser.id !== user?.id) return;
  user = nextUser;
  const account = app.querySelector(".account-name");
  if (account) account.textContent = accountName();
  const email = app.querySelector("#current-email");
  if (email) email.textContent = user.email || "No email set";
}

function profileView(view) {
  const emailChangeEnabled = config?.emailChangeEnabled === true;
  view.innerHTML = heading("Profile", "Manage your account details.") +
    (membership.can_manage ? '<section class="panel narrow"><h2>Workspace name</h2>' +
      '<p>The name appears on the sign-in screen and in the sidebar. Existing links still work after a rename.</p><form id="store-name-form">' +
      '<label>Workspace name<input name="store-name" maxlength="60" autocomplete="organization" required></label>' +
      '<div class="notice" role="status" hidden></div><button type="submit" class="primary">Save workspace name</button></form>' +
      '<label class="store-share">Workspace sign-in link<input id="store-sign-in-link" readonly value="' +
      escapeHtml(new URL(storeLink(store.slug), pageUrl.origin).href) + '"></label></section>' : '') +
    (membership.can_manage ? '<section class="panel narrow"><h2>Invite staff</h2>' +
      '<p>Generate a single-use code for a new staff member. The code expires in 24 hours.</p>' +
      '<form id="staff-invite"><label>Staff email<input name="staff-email" type="email" maxlength="254" required></label>' +
      '<div class="notice" role="status" hidden></div><button type="submit" class="primary">Generate invitation code</button></form>' +
      '<div id="staff-invite-result" class="store-share" hidden><p id="staff-invite-instructions"></p>' +
      '<label class="store-share">Invitation code<input id="staff-invite-code" readonly autocomplete="off" spellcheck="false"></label>' +
      '<div class="actions store-share"><button id="copy-invite" type="button">Copy invitation</button></div>' +
      '<label id="manual-invite" class="store-share" hidden>Full invitation<textarea rows="5" readonly spellcheck="false"></textarea></label>' +
      '<div id="copy-invite-status" class="notice" role="status" hidden></div></div></section>' : '') +
    '<section class="panel narrow"><h2>Display name</h2><form id="profile-name">' +
    '<label>Name<input name="display-name" maxlength="100" autocomplete="name"></label>' +
    '<div class="notice" role="status" hidden></div><button type="submit" class="primary">Save name</button></form></section>' +
    '<section class="panel narrow"><h2>Sign-in email</h2><p>Current email</p><p id="current-email">' +
    escapeHtml(user.email || "No email set") + '</p>' + (emailChangeEnabled ? '<form id="profile-email">' +
    '<label>New email<input name="new-email" type="email" autocomplete="email" required></label>' +
    '<div class="notice" role="status" hidden></div><button type="submit" class="primary">Request email change</button></form>' :
    '<p>Email changes will be available once confirmation emails are configured.</p>') + '</section>';

  const storeForm = view.querySelector("#store-name-form");
  if (storeForm) {
    const signInLink = view.querySelector("#store-sign-in-link");
    signInLink.onclick = () => signInLink.select();
    const input = storeForm.elements["store-name"];
    input.value = storeName;
    storeForm.onsubmit = event => {
      event.preventDefault();
      const name = input.value.trim();
      perform(storeForm, async () => {
        const storeId = store.id;
        const saved = check(await db.rpc("shop_rename_workspace", { p_store: storeId, p_name: name }));
        if (store?.id === storeId) {
          store = { ...store, ...saved };
          applyWorkspaceBrand(store);
        }
        return saved;
      }, saved => {
        if (input.value.trim() === name) input.value = saved.store_name;
        signInLink.value = new URL(storeLink(saved.slug), pageUrl.origin).href;
        showMessage(storeForm.querySelector(".notice"), "Workspace name saved.", "success");
      });
    };
  }

  const inviteForm = view.querySelector("#staff-invite");
  if (inviteForm) {
    const resultPanel = view.querySelector("#staff-invite-result");
    const codeInput = view.querySelector("#staff-invite-code");
    const instructions = view.querySelector("#staff-invite-instructions");
    const copyStatus = view.querySelector("#copy-invite-status");
    const copyButton = view.querySelector("#copy-invite");
    const manual = view.querySelector("#manual-invite");
    const message = manual.querySelector("textarea");
    codeInput.onclick = () => codeInput.select();
    copyButton.onclick = async () => {
      const signInUrl = new URL(storeLink(store.slug), pageUrl.origin).href;
      message.value = "Invitation code: " + codeInput.value + "\n\n" + instructions.textContent + "\n" + signInUrl;
      let copied = false;
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(message.value);
          copied = true;
        }
      } catch {
        // Use the selected text below if the browser restricts clipboard access.
      }
      if (!copyButton.isConnected || resultPanel.hidden) return;
      if (!copied) {
        manual.hidden = false;
        message.focus();
        message.select();
        message.setSelectionRange(0, message.value.length);
        try {
          copied = document.execCommand("copy");
        } catch {
          // Keep the full invitation visible and selected for manual copying.
        }
      }
      if (copied) {
        if (!manual.hidden) copyButton.focus();
        manual.hidden = true;
        showMessage(copyStatus, "Invitation copied.", "success");
      } else {
        showMessage(copyStatus, "Automatic copying was blocked. Copy the selected full invitation, including the code.");
      }
    };
    inviteForm.onsubmit = event => {
      event.preventDefault();
      const email = inviteForm.elements["staff-email"].value.trim();
      resultPanel.hidden = true;
      manual.hidden = true;
      codeInput.value = "";
      message.value = "";
      showMessage(copyStatus, "");
      perform(inviteForm, async () => check(await db.rpc("shop_create_staff_invitation", {
        p_store: store.id, p_email: email
      })), code => {
        instructions.textContent = "Open the workspace sign-in link, choose Create account and use " + email + ".";
        codeInput.value = code;
        resultPanel.hidden = false;
        showMessage(inviteForm.querySelector(".notice"), "Invitation code generated.", "success");
        codeInput.focus();
        codeInput.select();
      });
    };
  }

  const nameForm = view.querySelector("#profile-name");
  const nameInput = nameForm.elements["display-name"];
  nameInput.value = displayName();
  nameForm.onsubmit = event => {
    event.preventDefault();
    const name = nameInput.value.trim();
    perform(nameForm, async () => {
      const { user: updated } = check(await db.auth.updateUser({ data: { display_name: name } }));
      updateAccountDisplay(updated);
    }, () => {
      if (nameInput.value.trim() === name) nameInput.value = displayName();
      showMessage(nameForm.querySelector(".notice"), "Display name saved.", "success");
    });
  };

  if (!emailChangeEnabled) return;
  const emailForm = view.querySelector("#profile-email");
  const emailInput = emailForm.elements["new-email"];
  emailForm.onsubmit = event => {
    event.preventDefault();
    const email = emailInput.value.trim();
    if (email.toLowerCase() === user.email?.toLowerCase()) {
      showMessage(emailForm.querySelector(".notice"), "Enter a different email address.");
      return;
    }
    const emailRedirectTo = appBase.href;
    perform(emailForm, async () => {
      const result = await db.auth.updateUser({ email }, { emailRedirectTo });
      if (result.error?.code === "over_email_send_rate_limit") {
        throw new Error("Supabase has reached its email sending limit. Your sign-in email is unchanged. Try again later or ask your project administrator to review the Auth email limits.");
      }
      if (result.error?.code === "email_address_invalid") {
        throw new Error("Supabase could not validate an address for the confirmation email. Check both email addresses. If they are correct, ask your project administrator to check the Supabase Auth logs.");
      }
      if (result.error?.code === "email_address_not_authorized") {
        throw new Error("Your Supabase project cannot send confirmation email to one of these addresses. Ask your project administrator to configure a custom email sender.");
      }
      const { user: updated } = check(result);
      updateAccountDisplay(updated);
    }, () => {
      if (emailInput.value.trim() === email) emailForm.reset();
      showMessage(emailForm.querySelector(".notice"), user.email?.toLowerCase() === email.toLowerCase()
        ? "Sign-in email updated." : "Check your inboxes for confirmation links to complete the email change.", "success");
    });
  };
}

function historyRows(rows, manage = false) {
  if (!rows.length) return '<p class="empty">No submissions to show.</p>';
  return '<div class="table-scroll"><table class="history-table" role="table"><thead role="rowgroup"><tr role="row">' +
    '<th scope="col" role="columnheader">Form</th><th scope="col" role="columnheader">Record</th>' +
    '<th scope="col" role="columnheader">Submitted (UK time)</th>' +
    (manage ? '<th scope="col" role="columnheader">Actions</th>' : '') + '</tr></thead><tbody role="rowgroup">' + rows.map(row => {
      const template = templates.find(item => item.id === row.template_id);
      const fields = row.template_fields || template?.fields || [];
      const first = fields.find(field => field.type === "plate" && row.answers[field.id]) ||
        fields.find(field => row.answers[field.id] !== undefined);
      const answers = fields.filter(field => row.answers[field.id] !== undefined).map(field => {
        const value = row.answers[field.id];
        const content = field.type === "attachment" && value?.path
          ? '<button type="button" data-download-file="' + escapeHtml(value.path) + '" data-file-name="' +
            escapeHtml(value.name) + '">Download ' + escapeHtml(value.name) + '</button><span role="status"></span>'
          : escapeHtml(formatAnswer(value));
        return '<dt>' + escapeHtml(field.label) + '</dt><dd>' + content + '</dd>';
      }).join("");
      return '<tr role="row"><td role="cell">' + escapeHtml(row.template_name || template?.name || "Form") +
        '</td><td role="cell"><details><summary>' +
        escapeHtml(first ? formatAnswer(row.answers[first.id]) : "View answers") + '</summary><dl>' +
        (answers || "<dd>No answers recorded</dd>") + '</dl></details></td><td role="cell"><time datetime="' +
        escapeHtml(row.submitted_at) + '">' + formatter.format(new Date(row.submitted_at)) + '</time></td>' +
        (manage ? '<td role="cell"><div class="actions history-actions"><button data-record-edit="' + escapeHtml(row.id) +
          '">Edit</button><button class="danger" data-record-delete="' + escapeHtml(row.id) + '">Delete</button></div></td>' : '') + '</tr>';
    }).join("") + '</tbody></table></div>';
}

function formatAnswer(value) {
  if (Array.isArray(value)) return value.join(", ");
  if (value?.path && value?.name) return value.name;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return value;
}

app.addEventListener("click", async event => {
  const button = event.target.closest("[data-download-file]");
  if (!button) return;
  const status = button.nextElementSibling;
  button.disabled = true;
  status.textContent = "";
  try {
    const file = check(await db.storage.from(attachmentBucket).download(button.dataset.downloadFile));
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = button.dataset.fileName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  } catch {
    status.textContent = " Could not download this file. Please retry.";
  } finally {
    button.disabled = false;
  }
});

function historyQuery() {
  return db.from("shop_submissions").select("id,template_id,submitted_at,answers,template_name,template_fields,edit_revision,unique_year")
    .eq("store_id", store.id).is("deleted_at", null)
    .order("submitted_at", { ascending: false }).order("id", { ascending: false });
}

async function overview(view) {
  view.innerHTML = heading("Overview", "Review templates and submissions.") + '<p role="status">Loading overview…</p>';
  const [summary, recent] = await Promise.all([db.rpc("shop_summary", { p_store: store.id }), historyQuery().limit(5)]);
  if (!view.isConnected) return;
  const data = check(summary);
  const rows = check(recent);
  const cards = [["Today’s submissions", data.today], ["Total submissions", data.submissions],
    ["Saved templates", data.templates]];
  if (data.used_templates !== undefined) cards.push(["Templates with submissions", data.used_templates]);
  view.innerHTML = heading("Overview", "Review templates and submissions.") +
    '<section class="metrics" aria-label="Workspace totals">' + cards.map(([label, value]) =>
      '<div class="metric"><span>' + label + '</span><strong>' + Number(value).toLocaleString("en-GB") + '</strong></div>').join("") +
    '</section>' +
    '<section class="panel"><div class="section-heading"><h2>Recent submissions</h2><button id="all">View history</button></div>' +
    historyRows(rows) + '</section>';
  view.querySelector("#all").onclick = () => navigate("history");
}

function templateOptions(selected) {
  return templates.map(item => '<option value="' + escapeHtml(item.id) + '"' +
    (item.id === selected ? " selected" : "") + '>' + escapeHtml(item.name) + '</option>').join("");
}

const photoTextFields = new Set(["text", "textarea", "plate"]);
let ocrEngine;

function loadOcr() {
  if (!ocrEngine) {
    const assets = new URL("ocr/", appBase);
    ocrEngine = import(new URL("engine.mjs", assets).href)
      .then(async ({ PaddleOCR }) => {
        const runtime = await fetch(new URL("ort-wasm-simd-threaded.jsep.wasm.gz", assets));
        if (!runtime.ok || !runtime.body) throw new Error("Could not load the OCR runtime.");
        const bytes = await new Response(runtime.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
        const wasm = URL.createObjectURL(new Blob([bytes], { type: "application/wasm" }));
        let engine;
        try {
          engine = await PaddleOCR.create({
            textDetectionModelName: "PP-OCRv6_tiny_det",
            textRecognitionModelName: "PP-OCRv6_tiny_rec",
            textDetectionModelAsset: { url: new URL("detection.tar", assets).href },
            textRecognitionModelAsset: { url: new URL("recognition.tar", assets).href },
            initialize: false,
            worker: true,
            ortOptions: {
              backend: "wasm", numThreads: 1,
              wasmPaths: { mjs: new URL("ort-wasm-simd-threaded.jsep.mjs", assets).href, wasm }
            }
          });
          await engine.initialize();
          return engine;
        } catch (error) {
          await engine?.dispose();
          throw error;
        } finally {
          URL.revokeObjectURL(wasm);
        }
      })
      .catch(error => {
        ocrEngine = undefined;
        throw error;
      });
  }
  return ocrEngine;
}

async function prepareOcrImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 2500 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function connectPhotoText(form) {
  form.querySelectorAll("[data-photo-text]").forEach(group => {
    const field = group.querySelector("textarea, input:not([type=file])");
    const status = group.querySelector("[role=status]");
    const results = group.querySelector("[data-ocr-results]");
    const controls = [...group.querySelectorAll("button[data-photo]")];
    let request = 0;
    form.addEventListener("reset", () => {
      request++;
      if (results.open) results.close();
      controls.forEach(button => { button.disabled = false; });
      showMessage(status, "");
    });
    controls.forEach(button => {
      const picker = group.querySelector('input[data-picker="' + button.dataset.photo + '"]');
      button.onclick = () => {
        if (button.dataset.photo === "camera" && navigator.mediaDevices?.getUserMedia) {
          void capturePhoto(group, picker, status);
        } else {
          picker.click();
        }
      };
      picker.onchange = async () => {
        const file = picker.files[0];
        picker.value = "";
        if (!file) return;
        if (file.size > 15 * 1024 * 1024) {
          showMessage(status, "Choose an image smaller than 15 MB.");
          return;
        }
        const scan = ++request;
        const original = field.value;
        const current = () => group.isConnected && request === scan;
        controls.forEach(control => { control.disabled = true; });
        showMessage(status, "Reading the image…", "progress");
        try {
          const engine = await loadOcr();
          if (!current()) return;
          const image = await prepareOcrImage(file);
          if (!current()) return;
          const [result] = await engine.predict(image);
          if (!current()) return;
          const recognized = result.items.map(item => item.text.trim()).filter(Boolean).join("\n");
          if (!recognized) {
            showMessage(status, "No text was found. Try a clearer image or enter the text.");
          } else {
            chooseOcrText(group, field, status, recognized, original);
          }
        } catch {
          if (current()) showMessage(status, "Could not read the image. Try a clear JPEG or PNG, or enter the text.");
        } finally {
          if (current()) controls.forEach(control => { control.disabled = false; });
        }
      };
    });
  });
}

function chooseOcrText(group, field, status, recognized, original) {
  const dialog = group.querySelector("[data-ocr-results]");
  const text = dialog.querySelector("textarea");
  const lines = dialog.querySelector("[data-ocr-lines]");
  const selection = dialog.querySelector("[data-use-selection]");
  const all = dialog.querySelector("[data-use-all]");
  const hint = dialog.querySelector("[data-ocr-hint]");
  text.value = recognized;
  lines.replaceChildren();
  hint.textContent = "";
  function insert(value) {
    const chosen = value.trim();
    if (!chosen) {
      hint.textContent = "Highlight the text you want to use first.";
      text.focus();
      return;
    }
    dialog.close();
    if (field.value !== original) {
      showMessage(status, "You changed the field while it was scanning. Your text was kept.");
      return;
    }
    const result = field.tagName === "TEXTAREA" ? chosen : chosen.replace(/\s+/g, " ");
    field.value = result.slice(0, field.maxLength);
    field.focus();
    showMessage(status, result.length > field.maxLength
      ? "The result was shortened to fit this field. Review it before saving."
      : "Text added. Check it before saving.", "success");
  }
  for (const line of recognized.split(/\r?\n/).map(value => value.trim()).filter(Boolean)) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = line;
    button.onclick = () => insert(line);
    lines.append(button);
  }
  selection.onclick = () => insert(text.value.slice(text.selectionStart, text.selectionEnd));
  all.hidden = group.dataset.photoText === "plate";
  all.onclick = () => insert(text.value);
  dialog.querySelector("[data-close-ocr]").onclick = () => dialog.close();
  showMessage(status, "");
  dialog.showModal();
}

async function capturePhoto(group, picker, status) {
  const preview = group.querySelector(".photo-preview");
  if (!preview.showModal || typeof DataTransfer !== "function") {
    picker.click();
    return;
  }
  const video = preview.querySelector("video");
  const shutter = preview.querySelector("[data-shutter]");
  let stream;
  const cleanup = () => {
    observer.disconnect();
    stream?.getTracks().forEach(track => track.stop());
    video.srcObject = null;
    shutter.disabled = true;
  };
  const observer = new MutationObserver(() => {
    if (!group.isConnected) preview.close();
  });
  preview.addEventListener("close", cleanup, { once: true });
  preview.querySelector("[data-cancel]").onclick = () => preview.close();
  preview.showModal();
  observer.observe(document.body, { childList: true, subtree: true });
  shutter.onclick = () => {
    if (!video.videoWidth || !video.videoHeight) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d").drawImage(video, 0, 0);
    shutter.disabled = true;
    canvas.toBlob(photo => {
      if (!preview.open || !group.isConnected) return;
      preview.close();
      if (!photo) {
        showMessage(status, "Could not capture the image. Try again or upload a photo.");
        return;
      }
      const files = new DataTransfer();
      files.items.add(new File([photo], "capture.jpg", { type: "image/jpeg" }));
      picker.files = files.files;
      picker.dispatchEvent(new Event("change"));
    }, "image/jpeg", 0.92);
  };
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" } }, audio: false
    });
    if (!preview.open || !group.isConnected) {
      cleanup();
      return;
    }
    video.srcObject = stream;
    await video.play();
    if (preview.open) shutter.disabled = false;
  } catch {
    if (!preview.open) return;
    preview.close();
    showMessage(status, "Camera unavailable. Check your camera permission or upload an image.");
  }
}

function inputField(field, value, editing = false) {
  const label = escapeHtml(field.label);
  if (field.type === "label") return '<p class="form-label">' + label + '</p>';
  const required = field.required ? " required" : "";
  const name = ' name="' + escapeHtml(field.id) + '"' + required;
  const requiredMark = field.required ? ' <span class="required">*</span>' : '';
  if (field.type === "attachment") return attachmentInput(field, value, label, requiredMark);
  let input;
  if (field.type === "list") {
    const selected = new Set(Array.isArray(value) ? value : []);
    return '<fieldset class="choice-list"><legend>' + label + requiredMark + '</legend>' +
      field.options.map(option => '<label class="check"><input type="checkbox" name="' + escapeHtml(field.id) +
        '" value="' + escapeHtml(option) + '"' + (selected.has(option) ? ' checked' : '') + '><span>' +
        escapeHtml(option) + '</span></label>').join("") + '</fieldset>';
  } else if (field.type === "select") {
    input = '<select' + name + '><option value="">Choose an option</option>' +
      field.options.map(option => '<option value="' + escapeHtml(option) + '"' +
        (value === option ? ' selected' : '') + '>' + escapeHtml(option) + '</option>').join("") + '</select>';
  } else if (field.type === "textarea") {
    input = '<textarea' + name + ' maxlength="1000" rows="3">' + escapeHtml(value) + '</textarea>';
  } else if (field.type === "checkbox") {
    input = '<input type="checkbox"' + name + (value === true ? ' checked' : '') + '>';
    return '<label class="check">' + input + '<span>' + label + requiredMark + '</span></label>';
  } else {
    const type = ["number", "date"].includes(field.type) ? field.type : "text";
    const extras = field.type === "plate" ? ' autocapitalize="characters" spellcheck="false" maxlength="30" placeholder="AB12 CDE"' :
      type === "number" ? ' step="any"' : type === "text" ? ' maxlength="1000"' : '';
    const initial = type === "date" && !editing ? todayForDateInput() : value;
    input = '<input type="' + type + '"' + name + extras + ' value="' + escapeHtml(initial) + '">';
  }
  const labeled = '<label>' + label + requiredMark + input + '</label>';
  if (field.ocr !== true || !photoTextFields.has(field.type)) return labeled;
  return '<div data-photo-text="' + field.type + '">' + labeled +
    '<div class="actions photo-actions">' +
    '<button type="button" data-photo="upload" aria-label="Upload image for ' + label + '">Upload image</button>' +
    '<button type="button" data-photo="camera" aria-label="Capture image for ' + label + '">Capture image</button></div>' +
    '<input type="file" accept="image/*" data-picker="upload" hidden>' +
    '<input type="file" accept="image/*" capture="environment" data-picker="camera" hidden>' +
    '<dialog class="photo-preview" aria-label="Camera preview for ' + label + '">' +
    '<video autoplay muted playsinline aria-label="Live camera preview"></video>' +
    '<div class="actions photo-actions"><button type="button" data-shutter disabled>Take photo</button>' +
    '<button type="button" data-cancel>Cancel</button></div></dialog>' +
    '<dialog class="photo-preview ocr-results" data-ocr-results aria-label="Detected text for ' + label + '">' +
    '<h2>Detected text</h2><p>Tap a line, or highlight part of the text below.</p>' +
    '<div class="ocr-lines" data-ocr-lines aria-label="Detected lines"></div>' +
    '<label>Full OCR result<textarea rows="5" readonly></textarea></label>' +
    '<p data-ocr-hint role="status"></p><div class="actions">' +
    '<button type="button" data-use-selection>Use selected text</button>' +
    '<button type="button" data-use-all>Use all text</button>' +
    '<button type="button" data-close-ocr>Cancel</button></div></dialog>' +
    '<div role="status" class="notice" data-field-status hidden></div></div>';
}

function attachmentInput(field, value, label, requiredMark) {
  return '<fieldset data-attachment><legend>' + label + requiredMark + '</legend>' +
    '<label>Upload file<input type="file" name="' + escapeHtml(field.id) + '"></label>' +
    '<div class="actions photo-actions"><button type="button" data-attach-camera>Capture photo</button>' +
    '<button type="button" data-attach-clear>Clear selection</button></div>' +
    '<input type="file" accept="image/*" capture="environment" data-attach-picker hidden>' +
    '<dialog class="photo-preview" aria-label="Camera preview for ' + label + '">' +
    '<video autoplay muted playsinline aria-label="Live camera preview"></video>' +
    '<div class="actions photo-actions"><button type="button" data-shutter disabled>Take photo</button>' +
    '<button type="button" data-cancel>Cancel</button></div></dialog>' +
    '<p>One file per field, up to 50 MB. Documents, photos, video and audio are supported.</p>' +
    '<p role="status" data-attachment-status>' + (value?.name ? 'Saved file: ' + escapeHtml(value.name) : '') +
    '</p></fieldset>';
}

function connectAttachments(form) {
  for (const group of form.querySelectorAll("[data-attachment]")) {
    const upload = group.querySelector("input[name]");
    const camera = group.querySelector("[data-attach-picker]");
    const status = group.querySelector("[data-attachment-status]");
    const original = status.textContent;
    upload.onchange = () => {
      camera.value = "";
      status.textContent = upload.files[0]?.name || original;
    };
    camera.onchange = () => {
      if (!camera.files[0]) return;
      upload.value = "";
      status.textContent = camera.files[0].name;
    };
    group.querySelector("[data-attach-camera]").onclick = () => {
      if (navigator.mediaDevices?.getUserMedia) void capturePhoto(group, camera, status);
      else camera.click();
    };
    group.querySelector("[data-attach-clear]").onclick = () => {
      upload.value = "";
      camera.value = "";
      status.textContent = original;
    };
    form.addEventListener("reset", () => { status.textContent = original; });
  }
}

async function saveAttachmentAnswers(form, fields, action, previous = {}) {
  const answers = formAnswers(form, fields);
  const workspaceId = store.id;
  const uploader = user.id;
  const pending = [];
  for (const field of fields.filter(item => item.type === "attachment")) {
    const upload = form.elements.namedItem(field.id);
    const file = upload.files[0] || upload.closest("fieldset").querySelector("[data-attach-picker]").files[0];
    if (!file) {
      if (previous[field.id]) answers[field.id] = previous[field.id];
      else if (field.required) throw new Error(field.label + " is required.");
      continue;
    }
    if (!file.size || file.size > 50 * 1024 * 1024) {
      throw new Error(field.label + " must be a non-empty file up to 50 MB.");
    }
    pending.push({ field, file });
  }
  for (const { field, file } of pending) {
    let uploaded = uploadedFiles.get(file);
    if (!uploaded?.path.startsWith(workspaceId + "/" + uploader + "/")) {
      const path = workspaceId + "/" + uploader + "/" + crypto.randomUUID();
      check(await db.storage.from(attachmentBucket).upload(path, file));
      uploaded = { path, name: file.name.trim().slice(0, 255) || "Attachment" };
      uploadedFiles.set(file, uploaded);
    }
    answers[field.id] = uploaded;
  }
  return action(answers);
}

function formAnswers(form, fields) {
  const formData = new FormData(form);
  return Object.fromEntries(fields.filter(field => !["label", "attachment"].includes(field.type)).map(field => {
    const value = formData.get(field.id);
    if (field.type === "list") return [field.id, formData.getAll(field.id)];
    if (field.type === "checkbox") return [field.id, formData.has(field.id)];
    if (field.type === "number") return [field.id, value === "" ? null : Number(value)];
    return [field.id, value];
  }));
}

function submitView(view) {
  const template = templates.find(item => item.id === selectedTemplate) || templates[0];
  view.innerHTML = heading("Submit form", "Choose a template and record a submission.");
  if (!template) {
    view.innerHTML += '<div class="panel"><p>No saved templates are available.</p></div>';
    return;
  }
  selectedTemplate = template.id;
  renderWorkspaceNavigation();
  view.innerHTML += '<section class="panel narrow"><label for="template">Form template</label>' +
    '<select id="template">' + templateOptions(selectedTemplate) + '</select><hr><h2>' + escapeHtml(template.name) + '</h2>' +
    (template.annual_uniqueness ? '<p>Unique answers can be recorded once per calendar year (UK time).</p>' : '') +
    '<form id="submission">' + template.fields.map(field => inputField(field)).join("") +
    '<div class="notice" role="status" hidden></div><button type="submit" class="primary">Submit form</button></form></section>' +
    '<section class="panel" aria-labelledby="form-recent-title"><h2 id="form-recent-title">Last 5 submissions</h2>' +
    '<div id="form-recent"></div></section>';
  const recent = view.querySelector("#form-recent");
  let recentRequest = 0;
  async function refreshRecent() {
    const request = ++recentRequest;
    recent.innerHTML = '<p role="status">Loading submissions…</p>';
    try {
      const rows = check(await historyQuery().eq("template_id", template.id).limit(5));
      if (recent.isConnected && request === recentRequest) recent.innerHTML = historyRows(rows);
    } catch {
      if (!recent.isConnected || request !== recentRequest) return;
      recent.innerHTML = '<p role="status">Recent submissions could not be loaded.</p><button type="button">Retry</button>';
      recent.querySelector("button").onclick = refreshRecent;
    }
  }
  void refreshRecent();
  view.querySelector("#template").onchange = event => {
    selectedTemplate = event.target.value;
    submitView(view);
  };
  const form = view.querySelector("#submission");
  connectPhotoText(form);
  connectAttachments(form);
  form.onsubmit = event => {
    event.preventDefault();
    perform(form, () => saveAttachmentAnswers(form, template.fields, async answers => check(await db.rpc("shop_submit", {
      p_template: template.id, p_answers: answers,
      ...(template.revision ? { p_revision: template.revision } : {})
    }))), () => {
      const today = todayForDateInput();
      form.querySelectorAll('input[type="date"]').forEach(input => { input.defaultValue = today; });
      form.reset();
      showMessage(form.querySelector(".notice:not([data-field-status])"), "Submission saved.", "success");
      form.querySelector("input, select, textarea")?.focus();
      void refreshRecent();
    });
  };
}

function newField() {
  return { id: crypto.randomUUID(), label: "", type: "text", required: false, unique: false, optionsText: "" };
}

function templatesView(view) {
  view.innerHTML = heading("Templates", "Open an existing form or manage reusable templates.") +
    '<section class="panel"><h2>Saved templates</h2><div class="template-list">' + templates.map(item =>
      '<div><span><strong>' + escapeHtml(item.name) + '</strong><small>' +
      item.fields.filter(field => field.type !== "label").length + ' input fields</small></span>' +
      '<div class="actions"><button data-open="' + escapeHtml(item.id) + '">Open form</button>' +
      (membership.can_manage && item.revision
        ? '<button data-edit="' + escapeHtml(item.id) + '">Edit template</button>' +
          '<button data-versions="' + escapeHtml(item.id) + '">Version history</button>' : '') +
      (membership.can_manage && typeof item.show_in_navigation === "boolean" ?
        '<div class="navigation-control"><label class="navigation-switch"><input type="checkbox" role="switch" data-navigation="' +
        escapeHtml(item.id) + '" aria-label="Show ' + escapeHtml(item.name) + ' in navigation"' +
        (item.show_in_navigation ? ' checked' : '') +
        '><span class="switch-track" aria-hidden="true"></span>Show in navigation</label>' +
        '<small role="status" hidden></small></div>' : '') +
      '</div></div>').join("") +
    '</div></section>' + (membership.can_manage ? '<section class="panel builder"><h2>' +
      (editingTemplate ? 'Edit template' : 'Build a template') + '</h2>' +
      '<form id="builder"><label>Template name<input name="template-name" maxlength="100" required></label>' +
      '<div id="fields"></div><div class="notice" role="status" hidden></div><div class="actions">' +
      '<button type="button" id="add-field">Add field</button>' +
      (editingTemplate ? '<button type="button" id="cancel-edit">Cancel edit</button>' : '') +
      '<button type="submit" class="primary">' + (editingTemplate ? 'Save changes' : 'Save template') +
      '</button></div></form></section>' : '');
  view.querySelectorAll("[data-open]").forEach(button => {
    button.onclick = () => {
      selectedTemplate = button.dataset.open;
      navigate("submit");
    };
  });
  if (!membership.can_manage) return;
  view.querySelectorAll("[data-navigation]").forEach(input => {
    input.onchange = async () => {
      const id = input.dataset.navigation;
      const shown = input.checked;
      const signedInUser = user.id;
      const storeId = store.id;
      const status = input.closest(".navigation-control").querySelector("[role=status]");
      input.disabled = true;
      showMessage(status, "");
      try {
        const saved = check(await db.rpc("shop_set_template_navigation", { p_template: id, p_show: shown }));
        if (user?.id !== signedInUser || store?.id !== storeId) return;
        templates = templates.map(item => item.id === id ? { ...item, show_in_navigation: saved } : item);
        renderWorkspaceNavigation();
        const active = app.querySelector('[data-navigation="' + CSS.escape(id) + '"]');
        if (active) {
          active.checked = saved;
          showMessage(active.closest(".navigation-control").querySelector("[role=status]"),
            saved ? "Added to navigation." : "Removed from navigation.", "success");
        }
      } catch (error) {
        input.checked = !shown;
        if (input.isConnected) showMessage(status, error.message || "Could not change the shortcut.");
      } finally {
        input.disabled = false;
      }
    };
  });
  view.querySelectorAll("[data-versions]").forEach(button => {
    button.onclick = () => showVersions(view, templates.find(item => item.id === button.dataset.versions));
  });
  view.querySelectorAll("[data-edit]").forEach(button => {
    button.onclick = () => {
      editingTemplate = templates.find(item => item.id === button.dataset.edit);
      draftName = editingTemplate.name;
      draft = editingTemplate.fields.map(({ options, ...field }) => ({
        ...field, optionsText: options?.join("\n") || ""
      }));
      templatesView(view);
      view.querySelector('[name="template-name"]').focus();
    };
  });
  if (!draft.length) draft = [newField()];
  const form = view.querySelector("#builder");
  form.elements["template-name"].value = draftName;
  form.elements["template-name"].oninput = event => { draftName = event.target.value; };
  const cancel = form.querySelector("#cancel-edit");
  if (cancel) cancel.onclick = () => {
    editingTemplate = undefined;
    draft = [];
    draftName = "";
    templatesView(view);
  };
  renderFields(form);
  form.querySelector("#add-field").onclick = () => {
    if (draft.length >= 40) return;
    draft.push(newField());
    renderFields(form);
    form.querySelector(".field-card:last-child [data-prop=label]").focus();
  };
  form.onsubmit = event => {
    event.preventDefault();
    const fields = draft.map(({ optionsText, ocr, ...field }) => {
      if (field.type === "label") return { ...field, required: false, unique: false };
      if (field.type === "attachment") return { ...field, unique: false };
      if (["select", "list"].includes(field.type)) {
        return { ...field, options: optionsText.split(/\r?\n/).map(value => value.trim()).filter(Boolean) };
      }
      return ocr && photoTextFields.has(field.type) ? { ...field, ocr: true } : field;
    });
    const name = draftName.trim();
    const editing = editingTemplate;
    const savedBy = user.id;
    const controls = [...form.querySelectorAll("input, select, textarea, button[type=button]")]
      .filter(control => !control.disabled);
    controls.forEach(control => { control.disabled = true; });
    perform(form, async () => {
      const args = { p_name: name, p_fields: fields };
      const result = editing
        ? check(await db.rpc("shop_edit_template", { ...args, p_template: editing.id, p_revision: editing.revision }))
        : check(await db.rpc("shop_save_template", { ...args, p_store: store.id }));
      const id = editing ? editing.id : result;
      if (user?.id === savedBy) {
        if (editing) {
          templates = templates.map(item => item.id === id ? { ...item, name, fields, revision: result } : item);
        } else {
          templates.unshift({
            id, name, fields, protected_field_ids: [], revision: 1,
            show_in_navigation: false
          });
        }
        if (form.isConnected) {
          editingTemplate = undefined;
          draft = [];
          draftName = "";
        }
      }
      return id;
    }, id => {
      selectedTemplate = id;
      renderWorkspaceNavigation();
      templatesView(view);
      showMessage(view.querySelector(".notice"), editing ? "Changes saved." : "Template saved.", "success");
    }).finally(() => controls.forEach(control => { control.disabled = false; }));
  };
}

async function showVersions(view, template, message = "") {
  const manager = user.id;
  view.querySelector("#version-history")?.remove();
  const panel = document.createElement("section");
  panel.id = "version-history";
  panel.className = "panel";
  panel.innerHTML = '<h2 tabindex="-1">Version history · ' + escapeHtml(template.name) +
    '</h2><p role="status">Loading versions…</p>';
  view.querySelector(".builder").before(panel);
  panel.querySelector("h2").focus();
  try {
    const versions = [];
    for (let offset = 0; ; offset += 100) {
      const { data, error } = await db.from("shop_template_versions")
        .select("revision,name,fields,saved_at,restored_from,is_baseline")
        .eq("template_id", template.id).order("revision", { ascending: false }).range(offset, offset + 99);
      if (error) throw new Error(error.code === "PGRST205"
        ? "Apply the template version history migration in Supabase to enable this feature." : error.message);
      if (!panel.isConnected) return;
      versions.push(...data);
      if (data.length < 100) break;
    }
    if (!panel.isConnected) return;
    const latestRevision = versions[0]?.revision;
    const title = panel.querySelector("h2");
    panel.replaceChildren(title);
    panel.insertAdjacentHTML("beforeend", '<p role="status">' + escapeHtml(message ||
      "Restore an earlier version to make it current. The full history is kept.") + '</p>' +
      '<div class="template-list">' + versions.map(version => {
        const current = version.revision === latestRevision;
        const source = version.restored_from ? ' · Restored from version ' + version.restored_from : '';
        return '<div><details><summary>Version ' + version.revision + (current ? ' · Current' : '') + ' · ' +
          escapeHtml(version.name) + '</summary><small>' + (version.is_baseline ? 'Tracking started ' : '') +
          formatter.format(new Date(version.saved_at)) +
          escapeHtml(source) + '</small><ul>' + version.fields.map(field => '<li>' + escapeHtml(field.label) + ' · ' +
            escapeHtml(types[field.type]) + (field.required ? ' · Required' : '') + (field.unique ? ' · Unique' : '') +
            (field.ocr === true && photoTextFields.has(field.type) ? ' · Photo OCR enabled' : '') +
            (field.options?.length ? '<small>' + escapeHtml(field.options.join(", ")) + '</small>' : '') + '</li>').join("") +
          '</ul></details>' + (current ? '' : '<button data-restore="' + version.revision +
            '">Restore version ' + version.revision + '</button>') + '</div>';
      }).join("") + '</div>');
    panel.querySelectorAll("[data-restore]").forEach(button => {
      button.onclick = async () => {
        const revision = Number(button.dataset.restore);
        if (!window.confirm("Restore version " + revision + " of this template? This creates a new current version.")) return;
        const buttons = [...panel.querySelectorAll("[data-restore]")];
        buttons.forEach(control => { control.disabled = true; });
        try {
          const next = check(await db.rpc("shop_restore_template", {
            p_template: template.id, p_revision: latestRevision, p_restore_revision: revision
          }));
          const saved = versions.find(item => item.revision === revision);
          const restored = { ...template, name: saved.name, fields: saved.fields, revision: next };
          if (user?.id === manager) {
            templates = templates.map(item => item.id === restored.id ? restored : item);
            renderWorkspaceNavigation();
          }
          if (!panel.isConnected) return;
          if (editingTemplate?.id === restored.id) {
            editingTemplate = undefined;
            draft = [];
            draftName = "";
          }
          templatesView(view);
          await showVersions(view, restored, "Version " + revision + " restored as version " + next + ".");
        } catch (error) {
          if (panel.isConnected) showMessage(panel.querySelector("[role=status]"), error.message);
        } finally {
          buttons.forEach(control => { control.disabled = false; });
        }
      };
    });
  } catch (error) {
    if (panel.isConnected) showMessage(panel.querySelector("[role=status]"), error.message);
  }
}

function renderFields(form) {
  form.querySelector("#add-field").disabled = draft.length >= 40;
  const container = form.querySelector("#fields");
  container.innerHTML = draft.map((field, index) => {
    const protectedField = editingTemplate?.protected_field_ids?.includes(field.id);
    const locked = protectedField ? " disabled" : "";
    const typeOptions = Object.entries(types).map(([id, label]) => '<option value="' + id + '"' +
      (field.type === id ? ' selected' : '') + '>' + label + '</option>').join("");
    return '<fieldset class="field-card" data-index="' + index + '"><legend>Field ' + (index + 1) +
      ' of ' + draft.length +
      '</legend><div class="field-grid"><label>Label<input data-prop="label" value="' + escapeHtml(field.label) +
      '" maxlength="120" required></label><label>Type<select data-prop="type"' + locked + '>' + typeOptions + '</select></label></div>' +
      (["select", "list"].includes(field.type) ? '<label>Choices, one per line<textarea data-prop="optionsText" rows="3" required>' +
        escapeHtml(field.optionsText) + '</textarea></label>' : '') +
      '<div class="field-actions">' + (field.type === "label" ? '' : '<label class="check"><input type="checkbox" data-prop="required"' +
        (field.required ? ' checked' : '') + locked + '> Required</label>' +
        (field.type === "attachment" ? '' : '<label class="check"><input type="checkbox" data-prop="unique"' +
        (field.unique ? ' checked' : '') + locked + '> Unique</label>')) +
      (photoTextFields.has(field.type) ? '<label class="check"><input type="checkbox" data-prop="ocr"' +
        (field.ocr === true ? ' checked' : '') + '> Read text from photo (OCR)</label>' : '') +
      '<div class="field-controls"><button type="button" data-move="up"' +
      (index === 0 ? ' disabled' : '') + '>Move up</button>' +
      '<button type="button" data-move="down"' + (index === draft.length - 1 ? ' disabled' : '') + '>Move down</button>' +
      '<button type="button" data-remove' + (draft.length === 1 || protectedField ? ' disabled' : '') +
      '>Remove</button></div></div></fieldset>';
  }).join("");
  container.querySelectorAll("[data-prop]").forEach(input => {
    input.oninput = () => {
      const field = draft[Number(input.closest("fieldset").dataset.index)];
      field[input.dataset.prop] = input.type === "checkbox" ? input.checked : input.value;
      if (input.dataset.prop === "type") {
        const index = input.closest("fieldset").dataset.index;
        renderFields(form);
        container.querySelector('[data-index="' + index + '"] [data-prop=type]').focus();
      }
    };
  });
  container.querySelectorAll("[data-move]").forEach(button => {
    button.onclick = () => {
      const index = Number(button.closest("fieldset").dataset.index);
      const direction = button.dataset.move;
      const destination = index + (direction === "up" ? -1 : 1);
      [draft[index], draft[destination]] = [draft[destination], draft[index]];
      renderFields(form);
      const moved = container.querySelector('[data-index="' + destination + '"]');
      const sameControl = moved.querySelector('[data-move="' + direction + '"]:not(:disabled)');
      (sameControl || moved.querySelector("[data-prop=label]")).focus();
    };
  });
  container.querySelectorAll("[data-remove]").forEach(button => {
    button.onclick = () => {
      draft.splice(Number(button.closest("fieldset").dataset.index), 1);
      renderFields(form);
      form.querySelector("#add-field").focus();
    };
  });
}

async function historyView(view) {
  view.innerHTML = heading("Submission history", "Filter by template and expand a record to view its answers.") +
    '<div id="history-editor" hidden></div><p class="notice" id="history-notice" role="status" hidden></p>' +
    '<section class="panel"><label for="filter">Form template</label><select id="filter"><option value="">All templates</option>' +
    templateOptions(historyFilter) + '</select><div id="history-results" aria-live="polite"><p>Loading submissions…</p></div></section>';
  view.querySelector("#filter").onchange = event => {
    historyFilter = event.target.value;
    historyPage = 0;
    render();
    app.querySelector("#filter")?.focus();
  };
  const query = historyQuery();
  if (historyFilter) query.eq("template_id", historyFilter);
  const offset = historyPage * PAGE_SIZE;
  const rows = check(await query.range(offset, offset + PAGE_SIZE));
  if (!view.isConnected) return;
  if (!rows.length && historyPage > 0) {
    historyPage--;
    render();
    return;
  }
  const results = view.querySelector("#history-results");
  const notice = view.querySelector("#history-notice");
  if (historyMessage) {
    showMessage(notice, historyMessage, "success");
    historyMessage = "";
  }
  results.innerHTML = historyRows(rows.slice(0, PAGE_SIZE), membership.can_manage) + '<div class="pagination"><button id="previous"' +
    (historyPage === 0 ? ' disabled' : '') + '>Previous</button><span>Page ' + (historyPage + 1) + '</span><button id="next"' +
    (rows.length <= PAGE_SIZE ? ' disabled' : '') + '>Next</button></div>';
  results.querySelector("#previous").onclick = () => { historyPage--; render(); };
  results.querySelector("#next").onclick = () => { historyPage++; render(); };
  results.querySelectorAll("[data-record-edit]").forEach(button => {
    button.onclick = () => editSubmission(view, rows.find(row => row.id === button.dataset.recordEdit), button);
  });
  results.querySelectorAll("[data-record-delete]").forEach(button => {
    button.onclick = async () => {
      const row = rows.find(item => item.id === button.dataset.recordDelete);
      const note = row.unique_year ? " Its unique answers can then be recorded again for " + row.unique_year + "." :
        " Its unique answers can then be recorded again.";
      if (!window.confirm("Delete this submission from the workspace history?" + note)) return;
      button.disabled = true;
      showMessage(notice, "");
      try {
        check(await db.rpc("shop_delete_submission", { p_submission: row.id, p_expected: row.edit_revision }));
        if (!view.isConnected) return;
        historyMessage = "Submission deleted.";
        navigate("history");
      } catch (error) {
        if (view.isConnected) showMessage(notice, error.message || "Could not delete the submission.");
      } finally {
        button.disabled = false;
      }
    };
  });
}

function editSubmission(view, row, opener) {
  const editor = view.querySelector("#history-editor");
  const fields = row.template_fields;
  editor.hidden = false;
  editor.className = "panel narrow";
  editor.innerHTML = '<h2 tabindex="-1">Edit submission</h2><p>' + escapeHtml(row.template_name) + ' · ' +
    formatter.format(new Date(row.submitted_at)) + '</p>' +
    (row.unique_year ? '<p>Unique answers are checked against the original ' + row.unique_year + ' offer year.</p>' : '') +
    '<form>' + fields.map(field => inputField(field, row.answers[field.id], true)).join("") +
    '<div class="notice" role="status" hidden></div><div class="actions">' +
    '<button class="primary" type="submit">Save changes</button><button type="button" id="cancel-record">Cancel</button></div></form>';
  editor.querySelector("h2").focus();
  editor.querySelector("#cancel-record").onclick = () => {
    editor.hidden = true;
    editor.replaceChildren();
    opener.focus();
  };
  const form = editor.querySelector("form");
  connectPhotoText(form);
  connectAttachments(form);
  form.onsubmit = event => {
    event.preventDefault();
    perform(form, () => saveAttachmentAnswers(form, fields, async answers => check(await db.rpc("shop_edit_submission", {
      p_submission: row.id, p_expected: row.edit_revision, p_answers: answers
    })), row.answers), () => {
      historyMessage = "Submission updated.";
      navigate("history");
    });
  };
}

if (db) {
  let initialized = false;
  db.auth.onAuthStateChange((_event, session) => {
    const next = session?.user;
    if (initialized && next?.id === user?.id) {
      updateAccountDisplay(next);
      return;
    }
    initialized = true;
    user = next;
    const version = ++viewVersion;
    membership = undefined;
    store = undefined;
    templates = [];
    draft = [];
    draftName = "";
    editingTemplate = undefined;
    selectedTemplate = undefined;
    historyFilter = "";
    historyPage = 0;
    historyMessage = "";
    tab = "overview";
    setTimeout(() => {
      if (version !== viewVersion) return;
      if (user) loadWorkspace();
      else void brandedLogin(version);
    }, 0);
  });
} else {
  login();
}
app.removeAttribute("aria-busy");
