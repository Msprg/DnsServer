/*
Technitium DNS Server
Copyright (C) 2026  Shreyas Zare (shreyas@technitium.com)

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program.  If not, see <http://www.gnu.org/licenses/>.

*/

//
// URL routing for the web console.
//
// Keeps the address bar in sync with the view that is on screen so that a
// reload, a bookmark or a "duplicate tab" lands back where the user was, and
// so that the browser back/forward buttons behave the way they do on any
// other web app.
//
// State is carried in the query string of the existing path (History API), so
// no server side route/rewrite is needed and the SSO callback - which uses
// location.hash - is left alone.
//
// This file deliberately does not modify the existing view functions. It wraps
// them from the outside so that upstream changes stay easy to merge.
//

var Router = (function () {
    "use strict";

    //main panel tabs: route key -> id suffix used by mainPanelTabList*/mainPanelTabPane*
    var MAIN_TABS = [
        { key: "dashboard", id: "Dashboard" },
        { key: "zones", id: "Zones" },
        { key: "cache", id: "CachedZones" },
        { key: "allowed", id: "AllowedZones" },
        { key: "blocked", id: "BlockedZones" },
        { key: "apps", id: "Apps" },
        { key: "dnsclient", id: "DnsClient" },
        { key: "settings", id: "Settings", group: "settings" },
        { key: "dhcp", id: "Dhcp", group: "dhcp" },
        { key: "admin", id: "Admin", group: "admin" },
        { key: "logs", id: "Logs", group: "logs" },
        { key: "about", id: "About" }
    ];

    //nested tabs: group -> route key -> id suffix used by <group>TabList*/<group>TabPane*
    var SUB_TABS = {
        settings: [
            { key: "general", id: "General" },
            { key: "webservice", id: "WebService" },
            { key: "protocols", id: "OptionalProtocols" },
            { key: "tsig", id: "Tsig" },
            { key: "recursion", id: "Recursion" },
            { key: "cache", id: "Cache" },
            { key: "blocking", id: "Blocking" },
            { key: "forwarders", id: "ProxyForwarders" },
            { key: "logging", id: "Logging" }
        ],
        dhcp: [
            { key: "leases", id: "Leases" },
            { key: "scopes", id: "Scopes" }
        ],
        admin: [
            { key: "sessions", id: "Sessions" },
            { key: "users", id: "Users" },
            { key: "groups", id: "Groups" },
            { key: "permissions", id: "Permissions" },
            { key: "sso", id: "Sso" },
            { key: "ldap", id: "Ldap" },
            { key: "cluster", id: "Cluster" }
        ],
        logs: [
            { key: "view", id: "LogViewer" },
            { key: "query", id: "QueryLogs" }
        ]
    };

    //permission section guarding each main tab; null means always available
    var TAB_PERMISSION = {
        dashboard: "Dashboard",
        zones: "Zones",
        cache: "Cache",
        allowed: "Allowed",
        blocked: "Blocked",
        apps: "Apps",
        dnsclient: "DnsClient",
        settings: "Settings",
        dhcp: "DhcpServer",
        admin: "Administration",
        logs: "Logs",
        about: null
    };

    var suppressDepth = 0; //while > 0, view changes are applied without being recorded
    var started = false; //true once the main page is up and recording is allowed
    var currentState = null; //last state written to the address bar

    //Which of the two Zones views the user last asked for. showEditZone() hides
    //both panes, loads the records, calls showEditZonePage() and only then shows
    //the editor, so for the duration of that call neither pane is visible and
    //visibility alone cannot say which view we are in.
    var zoneEditorRequested = false;

    //whether the refreshZones() call in progress is one upstream returns from
    //without loading anything; decided before the call, which hides the list
    var zonesCallIsNoop = false;

    //Position of the current history entry, kept in history.state. popstate
    //does not say which way the user went or how far; comparing positions
    //does, and that is what lets a traversal be undone exactly. Nothing reads
    //the rest of history.state: the view is always rebuilt from the URL.
    //Read while this file is being evaluated: js/auth.js clears history.state
    //in its ready handler, long before start() could ask, and a reload must
    //resume at the position the entry had or every comparison after it is off.
    var entryIndex = 0;

    //False after landing on an entry that carries no position: one made before
    //positions were kept, or by something other than this router. Positions
    //are then not handed out either, until the user is back on an entry that
    //has one - a wrong position is worse than none.
    var indexKnown = true;

    try {
        entryIndex = indexOf(window.history.state) || 0;
    }
    catch (e) {
        entryIndex = 0;
    }

    function pushEntry(url) {
        if (!indexKnown) {
            window.history.pushState(null, "", url);
            return;
        }

        entryIndex++;
        window.history.pushState({ i: entryIndex }, "", url);
    }

    function replaceEntry(url) {
        window.history.replaceState(indexKnown ? { i: entryIndex } : null, "", url);
    }

    function indexOf(historyState) {
        return (historyState != null) && (typeof historyState.i === "number") ? historyState.i : null;
    }

    //Which cluster node selector belongs to which route. On a cluster the same
    //URL means a different thing on each node - a zone that can be edited on
    //one is a read-only copy on the next - so the node is part of the address:
    //without it a reload, a bookmark, a shared link or the back button reopens
    //the view on whichever node the selector happens to hold.
    var NODE_SELECTS = {
        "dashboard": "optDashboardClusterNode",
        "zones": "optZonesClusterNode",
        "cache": "optCachedZonesClusterNode",
        "dnsclient": "optDnsClientClusterNode",
        "settings": "optSettingsClusterNode",
        "dhcp": "optDhcpClusterNode",
        "admin.sessions": "optAdminSessionsClusterNode",
        "admin.cluster": "optAdminClusterNode",
        "logs": "optLogsClusterNode"
    };

    // ---------------------------------------------------------------- helpers

    function findMainTab(key) {
        for (var i = 0; i < MAIN_TABS.length; i++) {
            if (MAIN_TABS[i].key === key)
                return MAIN_TABS[i];
        }

        return null;
    }

    function findMainTabByElementId(elementId) {
        for (var i = 0; i < MAIN_TABS.length; i++) {
            if ("mainPanelTabList" + MAIN_TABS[i].id === elementId)
                return MAIN_TABS[i];
        }

        return null;
    }

    function findSubTab(group, key) {
        var list = SUB_TABS[group];
        if (list == null)
            return null;

        for (var i = 0; i < list.length; i++) {
            if (list[i].key === key)
                return list[i];
        }

        return null;
    }

    function findSubTabByElementId(elementId) {
        for (var group in SUB_TABS) {
            var list = SUB_TABS[group];

            for (var i = 0; i < list.length; i++) {
                if (group + "TabList" + list[i].id === elementId)
                    return { group: group, tab: list[i] };
            }
        }

        return null;
    }

    function activeSubTabKey(group) {
        var list = SUB_TABS[group];
        if (list == null)
            return null;

        for (var i = 0; i < list.length; i++) {
            if ($("#" + group + "TabList" + list[i].id).hasClass("active"))
                return list[i].key;
        }

        return null;
    }

    function activeMainTabKey() {
        for (var i = 0; i < MAIN_TABS.length; i++) {
            if ($("#mainPanelTabList" + MAIN_TABS[i].id).hasClass("active"))
                return MAIN_TABS[i].key;
        }

        return null;
    }

    function canView(tabKey) {
        var section = TAB_PERMISSION[tabKey];
        if (section == null)
            return true;

        if ((sessionData == null) || (sessionData.info == null) || (sessionData.info.permissions == null))
            return false;

        var permission = sessionData.info.permissions[section];
        return (permission != null) && permission.canView;
    }

    //splits "settings.recursion" into { tab: "settings", sub: "recursion" }
    function splitRoute(t) {
        if (t == null)
            return { tab: null, sub: null };

        var i = t.indexOf(".");
        if (i < 0)
            return { tab: t, sub: null };

        return { tab: t.substring(0, i), sub: t.substring(i + 1) };
    }

    // ------------------------------------------------------------ cluster node

    function isCluster() {
        return (typeof sessionData !== "undefined") && (sessionData != null) && (sessionData.info != null) && (sessionData.info.clusterInitialized === true);
    }

    function nodeSelectFor(t) {
        var route = splitRoute(t);

        if (route.tab == null)
            return null;

        var id = NODE_SELECTS[route.tab + "." + route.sub];

        if (id == null)
            id = NODE_SELECTS[route.tab];

        if (id == null)
            return null;

        var select = $("#" + id);

        return select.length === 0 ? null : select;
    }

    //Stamps the state with the node its view is showing. Done in one place, on
    //the way into the address bar, because half of the hooks below build their
    //state by hand. Always written on a cluster, default node or not: a URL
    //with no node in it means "whatever is selected", which is exactly the
    //ambiguity this is here to remove. Off a cluster there is nothing to say.
    function stampNode(state) {
        if (state == null)
            return state;

        delete state.node;

        if (!isCluster())
            return state;

        var select = nodeSelectFor(state.t);
        var node = select == null ? null : select.val();

        if ((node != null) && (node !== ""))
            state.node = node;

        return state;
    }

    //Points the route's selector at the node the URL names, before the view is
    //loaded. A node that no longer exists is ignored and the selector left
    //where it is. Set with .val() alone: the change event would reload the tab
    //a second time, behind the restore that is about to.
    function applyNode(state) {
        if (!isCluster() || (state.node == null) || (state.node === ""))
            return;

        var select = nodeSelectFor(state.t);

        if (select == null)
            return;

        var exists = select.children("option").filter(function () {
            return this.value === state.node;
        }).length > 0;

        if (!exists)
            return;

        //js/dhcp.js pins its selector while a scope is open, because Save
        //reads it again. Restoring the scopes view replaces that form; any
        //other DHCP view leaves it up, and must leave its node alone too.
        if (select.prop("disabled") && (state.t !== "dhcp.scopes"))
            return;

        select.val(state.node);

        //js/ux.js keeps the zone editor's own selector in step with the list's
        if (select.attr("id") === "optZonesClusterNode")
            $("#optEditZoneClusterNode").val(state.node);
    }

    // -------------------------------------------------------------- url <-> state

    function parseSearch(search) {
        var params = new URLSearchParams(search);
        var t = params.get("t");

        if ((t == null) || (t === ""))
            return null;

        var state = { t: t };

        params.forEach(function (value, key) {
            if (key !== "t")
                state[key] = value;
        });

        return state;
    }

    function parseUrl() {
        return parseSearch(window.location.search);
    }

    function buildUrl(state) {
        if ((state == null) || (state.t == null))
            return window.location.pathname;

        var params = new URLSearchParams();
        params.set("t", state.t);

        for (var key in state) {
            if (key === "t")
                continue;

            var value = state[key];
            if ((value == null) || (value === ""))
                continue;

            params.set(key, value);
        }

        return window.location.pathname + "?" + params.toString();
    }

    //identity of the "place" a state points at; used to decide whether a
    //navigation deserves its own history entry or should just refine the
    //current one (paging and filtering should not flood the back button)
    function placeKey(state) {
        if (state == null)
            return "";

        var key = state.t;

        switch (splitRoute(state.t).tab) {
            case "zones":
                key += "|" + (state.zone == null ? "" : state.zone);
                break;

            case "cache":
            case "allowed":
            case "blocked":
                key += "|" + (state.d == null ? "" : state.d);
                break;

            case "dhcp":
                key += "|" + (state.scope == null ? "" : state.scope);
                break;

            case "logs":
                key += "|" + (state.f == null ? "" : state.f);
                break;
        }

        return key;
    }

    // ------------------------------------------------- surviving an SSO login

    //The built in login form is an XHR: the page never navigates, so the route
    //captured when this file was evaluated is still in memory by the time
    //showPageMain() runs. Single sign-on is not. Clicking "OpenID Connect"
    //navigates to /sso/login, the provider bounces the browser around, and the
    //callback hands back a token cookie with a hard coded Location of "/".
    //Every trace of the requested view is gone by then.
    //
    //So the route is parked in sessionStorage, which is scoped to this tab and
    //this origin and therefore survives the trip out to the provider and back.
    var RETURN_TO_KEY = "routerReturnTo";
    var RETURN_TO_MAX_AGE = 30 * 60 * 1000;

    //A view carried over the login page belongs to whoever had it open: the
    //next person to sign in on this page must not land on it. So it travels
    //with that user's name, and showPageMain() drops it for anyone else. A
    //view with no owner came from a link, and links open for everyone.
    var lastUser = null;
    var pendingOwner = null;

    //upstream's logout() clears sessionData before it shows the login page, so
    //the name is remembered from the last time there was one to read
    function currentUser() {
        if ((typeof sessionData !== "undefined") && (sessionData != null) && (sessionData.username != null))
            lastUser = sessionData.username;

        return lastUser;
    }

    function stashReturnTo(state) {
        if ((state == null) || (state.t == null))
            return;

        var url = buildUrl(state);
        var query = url.indexOf("?");

        if (query < 0)
            return;

        try {
            window.sessionStorage.setItem(RETURN_TO_KEY, JSON.stringify({ q: url.substring(query), at: Date.now(), u: currentUser() }));
        }
        catch (e) {
            //storage unavailable or full; SSO logins just land on the default tab
        }
    }

    //True when this page load is the tail of an SSO round trip. The callback
    //sets a short lived "token" cookie and js/auth.js deletes it the moment it
    //has read it - but that happens in a ready handler, and this file is
    //evaluated before any of those run.
    //
    //Without this check a stale entry would hijack someone who simply typed the
    //bare console URL into the address bar of a tab they had used earlier.
    function isSsoReturn() {
        return /(?:^|;\s*)token=/.test(document.cookie);
    }

    function takeReturnTo() {
        var raw;

        try {
            raw = window.sessionStorage.getItem(RETURN_TO_KEY);
            window.sessionStorage.removeItem(RETURN_TO_KEY); //spent, whatever happens next
        }
        catch (e) {
            return null;
        }

        if (raw == null)
            return null;

        try {
            var parked = JSON.parse(raw);

            if ((parked == null) || (parked.q == null) || !(parked.at > 0))
                return null;

            if ((Date.now() - parked.at) > RETURN_TO_MAX_AGE)
                return null;

            pendingOwner = parked.u == null ? null : parked.u;

            return parseSearch(parked.q);
        }
        catch (e) {
            return null;
        }
    }

    // ------------------------------------------------------------- recording

    function record(state, forceReplace) {
        if (!started || (suppressDepth > 0) || (state == null))
            return;

        stampNode(state);

        //parked before the early return below: the view being re-recorded is
        //still the one an SSO login from this tab should come back to
        stashReturnTo(state);

        var url = buildUrl(state);

        if (url === (window.location.pathname + window.location.search)) {
            currentState = state;
            return;
        }

        if (forceReplace || (placeKey(state) === placeKey(currentState)))
            replaceEntry(url);
        else
            pushEntry(url);

        currentState = state;

        $(document).trigger("router:changed", [state]);
    }

    //builds the state for whatever is currently on screen
    function captureCurrent() {
        var tabKey = activeMainTabKey();
        if (tabKey == null)
            return null;

        var tab = findMainTab(tabKey);
        var state = { t: tabKey };

        if (tab.group != null) {
            var sub = activeSubTabKey(tab.group);
            if (sub != null)
                state.t = tabKey + "." + sub;
        }

        var capture = CAPTURE[tabKey];
        if (capture != null)
            capture(state);

        return stampNode(state);
    }

    function recordCurrent(forceReplace) {
        record(captureCurrent(), forceReplace);
    }

    //Trusts the panes when either of them is actually on screen, and falls back
    //to the last requested view while showEditZone() has both of them hidden.
    function inZoneEditor() {
        if ($("#divEditZone").is(":visible"))
            return true;

        if ($("#divViewZones").is(":visible"))
            return false;

        return zoneEditorRequested;
    }

    //per tab collection of the parameters worth putting in the URL
    var CAPTURE = {
        dashboard: function (state) {
            var range = $("input[name=rdStatType]:checked").val();

            setIfMeaningful(state, "range", range, "lastHour");

            if (range === "custom") {
                setIfMeaningful(state, "start", $("#dpCustomDayWiseStart").val());
                setIfMeaningful(state, "end", $("#dpCustomDayWiseEnd").val());
            }
        },

        zones: function (state) {
            if (inZoneEditor()) {
                var zone = $("#titleEditZone").attr("data-zone");
                if ((zone != null) && (zone !== ""))
                    state.zone = zone;

                setIfMeaningful(state, "p", $("#txtEditZonePageNumber").val(), "1");
                setIfMeaningful(state, "fn", $("#txtEditZoneFilterName").val());
                setIfMeaningful(state, "ft", $("#txtEditZoneFilterType").val());
            }
            else {
                setIfMeaningful(state, "p", $("#txtZonesPageNumber").val(), "1");
                setIfMeaningful(state, "fn", $("#txtZonesFilterName").val());
                setIfMeaningful(state, "ft", $("#optZonesFilterType").val());
            }
        },

        cache: function (state) {
            setIfMeaningful(state, "d", currentTreeDomain("#txtCachedZoneViewerTitle"));
        },

        allowed: function (state) {
            setIfMeaningful(state, "d", currentTreeDomain("#txtAllowedZoneViewerTitle"));
        },

        blocked: function (state) {
            setIfMeaningful(state, "d", currentTreeDomain("#txtBlockedZoneViewerTitle"));
        },

        dnsclient: function (state) {
            setIfMeaningful(state, "s", $("#txtDnsClientNameServer").val(), "This Server {this-server}");
            setIfMeaningful(state, "d", $("#txtDnsClientDomain").val());
            setIfMeaningful(state, "type", $("#optDnsClientType").val(), "A");
            setIfMeaningful(state, "proto", $("#optDnsClientProtocol").val(), "UDP");
            setIfMeaningful(state, "ecs", $("#txtDnsClientEDnsClientSubnet").val());

            if ($("#chkDnsClientDnssecValidation").prop("checked"))
                state.dnssec = "1";
        },

        dhcp: function (state) {
            if ($("#divDhcpEditScope").is(":visible")) {
                var scope = $("#txtDhcpScopeName").attr("data-name");
                if ((scope != null) && (scope !== ""))
                    state.scope = scope;
            }
        },

        logs: function (state) {
            if (state.t === "logs.view") {
                if ($("#divLogViewer").is(":visible"))
                    setIfMeaningful(state, "f", $("#txtLogViewerTitle").text());
            }
            else if (state.t === "logs.query") {
                if (!$("#divQueryLogsTable").is(":visible"))
                    return;

                setIfMeaningful(state, "app", $("#optQueryLogsAppName").val());
                setIfMeaningful(state, "cp", $("#optQueryLogsClassPath").val());
                setIfMeaningful(state, "p", $("#txtQueryLogPageNumber").val(), "1");
                setIfMeaningful(state, "desc", $("#optQueryLogsDescendingOrder").val(), "true");
                setIfMeaningful(state, "start", $("#txtQueryLogStart").val());
                setIfMeaningful(state, "end", $("#txtQueryLogEnd").val());
                setIfMeaningful(state, "client", $("#txtQueryLogClientIpAddress").val());
                setIfMeaningful(state, "proto", $("#optQueryLogsProtocol").val());
                setIfMeaningful(state, "rtype", $("#optQueryLogsResponseType").val());
                setIfMeaningful(state, "rcode", $("#optQueryLogsResponseCode").val());
                setIfMeaningful(state, "qname", $("#txtQueryLogQName").val());
                setIfMeaningful(state, "qtype", $("#txtQueryLogQType").val());
                setIfMeaningful(state, "qclass", $("#optQueryLogQClass").val());
            }
        }
    };

    function setIfMeaningful(state, key, value, defaultValue) {
        if ((value == null) || (value === ""))
            return;

        value = String(value);

        if ((defaultValue != null) && (value === defaultValue))
            return;

        state[key] = value;
    }

    //the cache/allowed/blocked viewers keep the browsed node only as the text
    //of their title element, using "<ROOT>" as the sentinel for the root
    function currentTreeDomain(titleSelector) {
        var domain = $(titleSelector).text();

        if ((domain == null) || (domain === "<ROOT>"))
            return null;

        return domain;
    }

    // --------------------------------------------------------------- applying

    function suppress(action) {
        suppressDepth++;

        try {
            action();
        }
        finally {
            suppressDepth--;
        }
    }

    //activates a tab without firing its inline onclick handler, so that the
    //restore logic below stays in full control of what gets loaded and in
    //what order. False when the tab did not end up active, which includes a
    //show.bs.tab handler vetoing it (js/ux.js, for unsaved settings).
    function activateTab(elementId) {
        var li = $("#" + elementId);

        if ((li.length === 0) || !li.is(":visible"))
            return false;

        li.children("a").first().tab("show");
        return li.hasClass("active");
    }

    //whether applyNode() would move the route's selector to another node
    function changesNode(state) {
        if (!isCluster() || (state.node == null) || (state.node === ""))
            return false;

        var select = nodeSelectFor(state.t);

        if ((select == null) || (select.val() === state.node))
            return false;

        return select.children("option").filter(function () {
            return this.value === state.node;
        }).length > 0;
    }

    //True when the last applyState() left the view alone because the user
    //chose to stay with unsaved changes, as opposed to the state not being
    //one this user can open.
    var applyRefused = false;

    function applyState(state) {
        applyRefused = false;

        if (state == null)
            return false;

        var route = splitRoute(state.t);
        var tab = findMainTab(route.tab);

        if ((tab == null) || !canView(route.tab))
            return false;

        //Settings already on screen, on the same node, only needs its sub tab
        //moved. Reloading it would throw away whatever is being edited. On
        //another node it is a reload, so ask first, before anything moves.
        var stayed = false;

        if ((tab.group === "settings") && $("#mainPanelTabList" + tab.id).hasClass("active")) {
            if (!changesNode(state))
                stayed = true;
            else if ((typeof UX !== "undefined") && (typeof UX.confirmDiscardSettings === "function") && !UX.confirmDiscardSettings()) {
                applyRefused = true;
                return false;
            }
        }

        var applied = false;

        suppress(function () {
            if (!activateTab("mainPanelTabList" + tab.id)) {
                //visible, yet not activated: the user chose to stay put
                applyRefused = $("#mainPanelTabList" + tab.id).is(":visible");
                return;
            }

            var activeSub = route.sub;

            if (tab.group != null) {
                if (route.sub != null) {
                    var sub = findSubTab(tab.group, route.sub);
                    if (sub != null) {
                        //Settings hides sub tabs per node, and what is hidden
                        //now is the previous node's layout. The load below
                        //sets it again for the node about to be applied, and
                        //falls back to General where the tab does not exist.
                        //Without a load (stayed) what is hidden is current.
                        if ((tab.group === "settings") && !stayed)
                            $("#settingsTabList" + sub.id).show();

                        activateTab(tab.group + "TabList" + sub.id);
                    }
                }

                //a sub tab this user cannot see will not have activated, so
                //restore whatever is actually on screen rather than what the
                //URL asked for
                activeSub = activeSubTabKey(tab.group);
            }

            //keyed on the sub tab that actually activated, so that a node meant
            //for one Administration sub tab is not applied to another
            var landed = { t: (tab.group != null) && (activeSub != null) ? route.tab + "." + activeSub : state.t, node: state.node };

            applyNode(landed);

            var restore = RESTORE[route.tab];
            if (restore != null)
                restore(state, activeSub, stayed);

            applied = true;
        });

        if (applied) {
            //the node the view really opened on, which is not the one the URL
            //asked for when that node has left the cluster
            stampNode(state);

            currentState = state;
            $(document).trigger("router:changed", [state]);
        }

        return applied;
    }

    //per tab reload of whatever the tab's own onclick handler would have done,
    //plus the extra state carried in the URL
    var RESTORE = {
        dashboard: function (state) {
            var range = state.range == null ? "lastHour" : state.range;
            var radio = $("input[name=rdStatType][value='" + range + "']");

            if (radio.length > 0) {
                radio.prop("checked", true);

                //the range picker is a bootstrap button group, so the visual
                //selection lives on the wrapping label, not on the radio
                radio.closest(".btn-group").children("label").removeClass("active");
                radio.closest("label").addClass("active");
            }

            if (range === "custom") {
                $("#divCustomDayWise").show();
                $("#dpCustomDayWiseStart").val(state.start == null ? "" : state.start);
                $("#dpCustomDayWiseEnd").val(state.end == null ? "" : state.end);
            }
            else {
                $("#divCustomDayWise").hide();
            }

            refreshDashboard();
        },

        zones: function (state) {
            if ((state.zone != null) && (state.zone !== "")) {
                //goes straight to the zone; refreshZones() is deliberately not
                //called here because its response would race with this one and
                //flip the view back to the zone list
                showEditZone(state.zone, state.p == null ? 1 : Number(state.p), state.fn == null ? "" : state.fn, state.ft == null ? "" : state.ft);
                return;
            }

            $("#txtZonesFilterName").val(state.fn == null ? "" : state.fn);
            $("#optZonesFilterType").val(state.ft == null ? "" : state.ft);
            $("#divEditZone").hide();
            $("#divViewZones").show();

            refreshZones(false, state.p == null ? 1 : Number(state.p));
        },

        cache: function (state) {
            refreshCachedZonesList(state.d == null ? "" : state.d);
        },

        allowed: function (state) {
            refreshAllowedZonesList(state.d == null ? "" : state.d);
        },

        blocked: function (state) {
            refreshBlockedZonesList(state.d == null ? "" : state.d);
        },

        apps: function () {
            refreshApps();
        },

        dnsclient: function (state) {
            //CAPTURE.dnsclient leaves the default out, so no s is that default
            $("#txtDnsClientNameServer").val(state.s == null ? "This Server {this-server}" : state.s);

            $("#txtDnsClientDomain").val(state.d == null ? "" : state.d);
            $("#optDnsClientType").val(state.type == null ? "A" : state.type);
            $("#optDnsClientProtocol").val(state.proto == null ? "UDP" : state.proto);
            $("#txtDnsClientEDnsClientSubnet").val(state.ecs == null ? "" : state.ecs);
            $("#chkDnsClientDnssecValidation").prop("checked", state.dnssec === "1");

            if ((state.d != null) && (state.d !== ""))
                resolveQuery();
        },

        settings: function (state, sub, stayed) {
            if (!stayed)
                refreshDnsSettings();
        },

        dhcp: function (state, sub) {
            if (sub === "scopes") {
                if ((state.scope != null) && (state.scope !== "")) {
                    //same race as the zone editor: loading the scope list here
                    //would hide the scope being restored
                    showEditDhcpScope(state.scope);
                    return;
                }

                $("#divDhcpEditScope").hide();
                $("#divDhcpViewScopes").show();
                refreshDhcpScopes(false);
                return;
            }

            refreshDhcpLeases();
        },

        admin: function (state, sub) {
            switch (sub) {
                case "users":
                    refreshAdminUsers();
                    break;

                case "groups":
                    refreshAdminGroups();
                    break;

                case "permissions":
                    refreshAdminPermissions();
                    break;

                case "sso":
                    refreshAdminSsoConfig();
                    break;

                case "ldap":
                    refreshAdminLdapConfig();
                    break;

                case "cluster":
                    refreshAdminCluster();
                    break;

                default:
                    refreshAdminSessions();
                    break;
            }
        },

        logs: function (state, sub) {
            if (sub === "query") {
                applyQueryLogsFilters(state);
                //any filter at all means a query had been asked for; a
                //dashboard drill-down often carries nothing but a response
                //code and a start time
                var asked = false;

                for (var key in state) {
                    if ((key !== "t") && (key !== "node") && (state[key] != null) && (state[key] !== ""))
                        asked = true;
                }

                refreshQueryLogsTab(asked);
                return;
            }

            //refreshLogFilesList opens the named file once the list has loaded
            if ((state.f != null) && (state.f !== ""))
                refreshLogFilesList(state.f);
            else
                refreshLogFilesList();
        },

        about: function () {
        }
    };

    //The app and class path lists are filled by a request that has not been
    //made yet on a cold load, and upstream keeps whichever value the selects
    //hold when it makes it. An option that is not there yet cannot be
    //selected, so it is put there.
    function selectOrAdd(select, value) {
        var exists = select.children("option").filter(function () {
            return this.value === value;
        }).length > 0;

        if (!exists)
            select.append($("<option></option>").text(value));

        select.val(value);
    }

    function applyQueryLogsFilters(state) {
        if (state.app != null)
            selectOrAdd($("#optQueryLogsAppName"), state.app);

        if (state.cp != null)
            selectOrAdd($("#optQueryLogsClassPath"), state.cp);

        $("#txtQueryLogPageNumber").val(state.p == null ? 1 : state.p);

        //a filter the URL does not mention is a filter that is off, not one
        //to be left as the last view had it
        $("#optQueryLogsDescendingOrder").val(state.desc == null ? "true" : state.desc);

        $("#txtQueryLogStart").val(state.start == null ? "" : state.start);
        $("#txtQueryLogEnd").val(state.end == null ? "" : state.end);
        $("#txtQueryLogClientIpAddress").val(state.client == null ? "" : state.client);

        $("#optQueryLogsProtocol").val(state.proto == null ? "" : state.proto);
        $("#optQueryLogsResponseType").val(state.rtype == null ? "" : state.rtype);
        $("#optQueryLogsResponseCode").val(state.rcode == null ? "" : state.rcode);

        $("#txtQueryLogQName").val(state.qname == null ? "" : state.qname);
        $("#txtQueryLogQType").val(state.qtype == null ? "" : state.qtype);

        $("#optQueryLogQClass").val(state.qclass == null ? "" : state.qclass);
    }

    // ------------------------------------------------------------------ hooks

    //wraps a global function so that the URL is updated whenever it is called,
    //leaving the original implementation untouched
    function wrap(name, onCall) {
        var original = window[name];

        if (typeof original !== "function")
            return;

        window[name] = function () {
            var result = original.apply(this, arguments);

            if (started && (suppressDepth === 0)) {
                try {
                    onCall.apply(this, arguments);
                }
                catch (e) {
                    //never let routing break a working view
                    if ((window.console != null) && (window.console.warn != null))
                        window.console.warn("Router: failed to record navigation for " + name, e);
                }
            }

            return result;
        };
    }

    //like wrap(), but the callback runs on every call, including while the
    //router is suppressed; used only to track view state, never to record
    function observe(name, onCall) {
        var original = window[name];

        if (typeof original !== "function")
            return;

        window[name] = function () {
            try {
                onCall.apply(this, arguments);
            }
            catch (e) {
                //tracking must never break the view
            }

            return original.apply(this, arguments);
        };
    }

    function installFunctionHooks() {
        //has to be tracked separately from recording: a zone opened by a URL
        //restore is suppressed, but the router still needs to know where it is
        observe("showEditZone", function () {
            zoneEditorRequested = true;
        });

        //Upstream returns without loading anything when asked with
        //checkDisplay while the list is not up - the Zones tab's own onclick
        //does, even from inside the editor - so that call leaves the view as
        //it was. Runs before upstream, which hides the list when it does load.
        observe("refreshZones", function (checkDisplay) {
            zonesCallIsNoop = !!checkDisplay && ($("#divViewZones").css("display") === "none");

            if (!zonesCallIsNoop)
                zoneEditorRequested = false;
        });

        //when the session ends, stop recording but remember where the user was
        //so that logging back in returns them to it
        var originalShowPageLogin = window.showPageLogin;

        if (typeof originalShowPageLogin === "function") {
            window.showPageLogin = function () {
                if (started) {
                    pendingState = currentState == null ? parseUrl() : currentState;
                    pendingOwner = currentUser();
                    started = false;
                    currentState = null;

                    //logging back in may go via SSO, which loses the page
                    stashReturnTo(pendingState);

                    //Signed out, rather than timed out: take the view out of
                    //the address bar too, or a reload of the login page would
                    //turn it into a link for whoever signs in next.
                    if ((typeof sessionData === "undefined") || (sessionData == null))
                        replaceEntry(window.location.pathname);
                }

                return originalShowPageLogin.apply(this, arguments);
            };
        }

        //before upstream's own code, which picks its default loads and nodes
        //by whether a route is pending
        var originalShowPageMain = window.showPageMain;

        if (typeof originalShowPageMain === "function") {
            window.showPageMain = function () {
                if ((pendingOwner != null) && (pendingOwner !== currentUser()))
                    pendingState = null;

                pendingOwner = null;

                return originalShowPageMain.apply(this, arguments);
            };
        }

        wrap("showEditZone", function (zone, pageNumber, filterName, filterType) {
            if ((zone == null) || (zone === ""))
                return; //showEditZonePage records the zone once the response lands

            var state = { t: "zones", zone: zone };

            setIfMeaningful(state, "p", pageNumber, "1");
            setIfMeaningful(state, "fn", filterName);
            setIfMeaningful(state, "ft", filterType);

            record(state);
        });

        //fired from inside showEditZone once the records are in, and on every
        //page/filter change within a zone: refines the entry rather than
        //adding one
        wrap("showEditZonePage", function () {
            if (!$("#mainPanelTabListZones").hasClass("active"))
                return;

            recordCurrent(true);
        });

        wrap("refreshZones", function (checkDisplay, pageNumber) {
            if (!$("#mainPanelTabListZones").hasClass("active") || zonesCallIsNoop)
                return;

            var state = { t: "zones" };

            setIfMeaningful(state, "p", pageNumber == null ? $("#txtZonesPageNumber").val() : pageNumber, "1");
            setIfMeaningful(state, "fn", $("#txtZonesFilterName").val());
            setIfMeaningful(state, "ft", $("#optZonesFilterType").val());

            record(state);
        });

        wrap("resolveQuery", function () {
            if (!$("#mainPanelTabListDnsClient").hasClass("active"))
                return;

            recordCurrent();
        });

        wrap("viewLog", function (logFile) {
            //the sub tab keeps its active class after the user leaves Logs, and
            //this is called late, from the response that lists the log files
            if (!$("#logsTabListLogViewer").hasClass("active") || !$("#mainPanelTabListLogs").hasClass("active"))
                return;

            record({ t: "logs.view", f: logFile });
        });

        //The dashboard's drill-downs and the footer's About link switch tabs
        //by toggling classes, so no shown.bs.tab fires and nothing recorded
        //the move. The next thing to be recorded then overwrote the entry of
        //the tab that had been left, and Back skipped it.
        wrap("showQueryLogs", function () {
            //the form, not CAPTURE.logs: the filters the drill-down just set
            //are the whole point of the entry, and the table that CAPTURE.logs
            //waits for is not up until the query has come back
            record(queryLogsFormState(null));
        });

        wrap("showAbout", function () {
            recordCurrent();
        });

        wrap("queryLogs", function (pageNumber, liveUpdate) {
            //the sub tab keeps its active class after the user leaves Logs, and
            //this can be called late, from the response that lists the log apps
            if (liveUpdate || !$("#logsTabListQueryLogs").hasClass("active") || !$("#mainPanelTabListLogs").hasClass("active"))
                return;

            //Not forced to replace: every query logs state shares one place
            //key, so paging and filtering still refine the entry, while
            //arriving from another tab adds one that Back can undo.
            record(queryLogsFormState(pageNumber));
        });

        wrap("showEditDhcpScope", function (scopeName) {
            record({ t: "dhcp.scopes", scope: scopeName });
        });

        wrap("refreshDhcpScopes", function (checkDisplay) {
            //upstream returns without loading anything when asked this way
            //with a scope open - the Scopes tab's own onclick does
            if (!$("#dhcpTabListScopes").hasClass("active") || (checkDisplay && ($("#divDhcpEditScope").css("display") !== "none")))
                return;

            record({ t: "dhcp.scopes" });
        });
    }

    //the table is only shown once the response lands, so this reads the form
    //directly instead of going through CAPTURE.logs
    function queryLogsFormState(pageNumber) {
        var state = { t: "logs.query" };

        setIfMeaningful(state, "app", $("#optQueryLogsAppName").val());
        setIfMeaningful(state, "cp", $("#optQueryLogsClassPath").val());
        setIfMeaningful(state, "p", pageNumber == null ? $("#txtQueryLogPageNumber").val() : pageNumber, "1");
        setIfMeaningful(state, "desc", $("#optQueryLogsDescendingOrder").val(), "true");
        setIfMeaningful(state, "start", $("#txtQueryLogStart").val());
        setIfMeaningful(state, "end", $("#txtQueryLogEnd").val());
        setIfMeaningful(state, "client", $("#txtQueryLogClientIpAddress").val());
        setIfMeaningful(state, "proto", $("#optQueryLogsProtocol").val());
        setIfMeaningful(state, "rtype", $("#optQueryLogsResponseType").val());
        setIfMeaningful(state, "rcode", $("#optQueryLogsResponseCode").val());
        setIfMeaningful(state, "qname", $("#txtQueryLogQName").val());
        setIfMeaningful(state, "qtype", $("#txtQueryLogQType").val());
        setIfMeaningful(state, "qclass", $("#optQueryLogQClass").val());

        return state;
    }

    //the dashboard range picker and its custom date range are plain form
    //controls with no function of their own to wrap
    function installDashboardHooks() {
        $(document).on("change", "input[name=rdStatType]", function () {
            if ($("#mainPanelTabListDashboard").hasClass("active"))
                recordCurrent();
        });

        $(document).on("click", "#btnCustomDayWise", function () {
            if ($("#mainPanelTabListDashboard").hasClass("active"))
                recordCurrent(true);
        });
    }

    function installTabHooks() {
        $(document).on("shown.bs.tab", 'a[data-toggle="tab"]', function () {
            if (!started || (suppressDepth > 0))
                return;

            var elementId = $(this).parent("li").attr("id");
            if (elementId == null)
                return;

            //ignore tab strips that live inside modals
            if ((findMainTabByElementId(elementId) == null) && (findSubTabByElementId(elementId) == null))
                return;

            //The Dashboard tab's own onclick calls refreshDashboard() before
            //bootstrap has activated the pane, and refreshDashboard() returns
            //early for an inactive pane - so clicking back to the dashboard
            //showed whatever it held when it was left. A custom range with a
            //date missing is skipped: it would only raise "select a date".
            if ((elementId === "mainPanelTabListDashboard") && (typeof refreshDashboard === "function")) {
                var custom = $("input[name=rdStatType]:checked").val() === "custom";

                if (!custom || (($("#dpCustomDayWiseStart").val() !== "") && ($("#dpCustomDayWiseEnd").val() !== "")))
                    refreshDashboard();
            }

            recordCurrent();
        });
    }

    //A node picked by hand belongs in the URL too. Zones and Logs get there on
    //their own, through the functions their selectors call; the rest have
    //nothing to wrap. Refines the entry rather than adding one: it is the same
    //place, seen from another node. The zone editor's selector is left to
    //js/ux.js, which reopens the zone and so records it.
    function installNodeHooks() {
        $(document).on("change", ".cluster-node-dropdown", function () {
            if (!started || (suppressDepth > 0) || (this.id === "optEditZoneClusterNode"))
                return;

            var state = captureCurrent();

            //CAPTURE.logs waits for the results table, which the query the
            //inline onchange has just started hides: keep the filters that
            //query recorded and let record() restamp the node
            if ((state != null) && (state.t === "logs.query") && (currentState != null) && (currentState.t === "logs.query"))
                state = $.extend({}, currentState);

            record(state, true);
        });
    }

    //showPageMain() rebuilds the node selectors and then loads its default
    //tabs from them, all before start(). Seeded from localStorage, those loads
    //asked another node than the URL names, and nothing upstream discards the
    //answer that arrives second. Pointing the selector at the URL's node as
    //part of that first rebuild makes both loads ask for the same one.
    function installPendingNodeHook() {
        var original = window.updateAllClusterNodeDropDowns;

        if (typeof original !== "function")
            return;

        window.updateAllClusterNodeDropDowns = function () {
            var result = original.apply(this, arguments);

            if (!started && (pendingState != null)) {
                try {
                    applyNode(pendingState);
                }
                catch (e) {
                    //start() applies it again
                }
            }

            return result;
        };
    }

    //the cache/allowed/blocked browsers have no callback to hook, so watch the
    //element that holds the node they are showing
    function installTreeObservers() {
        if (typeof MutationObserver === "undefined")
            return;

        var trees = [
            { key: "cache", titleId: "txtCachedZoneViewerTitle", listId: "mainPanelTabListCachedZones" },
            { key: "allowed", titleId: "txtAllowedZoneViewerTitle", listId: "mainPanelTabListAllowedZones" },
            { key: "blocked", titleId: "txtBlockedZoneViewerTitle", listId: "mainPanelTabListBlockedZones" }
        ];

        for (var i = 0; i < trees.length; i++) {
            (function (tree) {
                var element = document.getElementById(tree.titleId);
                if (element == null)
                    return;

                new MutationObserver(function () {
                    if (!started || (suppressDepth > 0))
                        return;

                    if (!$("#" + tree.listId).hasClass("active"))
                        return;

                    recordCurrent();
                }).observe(element, { childList: true, characterData: true, subtree: true });
            })(trees[i]);
        }
    }

    function installHistoryHook() {
        var undoingTraversal = false;
        var undoingTimer = null;

        //steps history back to the entry the screen still shows, so it is
        //exactly what it was before Back (or Forward) was pressed
        function undoTraversal(arrivedAt) {
            if (indexKnown && (arrivedAt != null) && (arrivedAt !== entryIndex)) {
                undoingTraversal = true;
                window.history.go(entryIndex - arrivedAt);

                //a go() that leads nowhere fires nothing, and the next
                //real navigation must not be mistaken for its return
                undoingTimer = setTimeout(function () {
                    undoingTraversal = false;
                }, 1000);
            }
            else if (currentState != null) {
                //an entry from before positions were kept: the best that
                //can be done is to put the current view back on top
                pushEntry(buildUrl(currentState));
            }
        }

        window.addEventListener("popstate", function (e) {
            if (!started)
                return;

            var arrivedAt = indexOf(e.state);

            //the traversal below, coming back round
            if (undoingTraversal) {
                undoingTraversal = false;
                clearTimeout(undoingTimer);

                if (arrivedAt != null)
                    entryIndex = arrivedAt;

                return;
            }

            //A dialog is open. Loading another view behind it is how a record
            //form opened for one zone ended up saving into another: the form
            //reads its zone from the editor behind it when Save is pressed.
            //Back (or Forward) closes the dialog instead, and the traversal is
            //reversed, so the history is exactly what it was before the key
            //was pressed. bootstrap's own bookkeeping is asked rather than the
            //"in" class, which is only added once the fade has started.
            var dialogs = $(".modal").filter(function () {
                var modal = $(this).data("bs.modal");
                return (modal != null) && (modal.isShown === true);
            });

            if (dialogs.length > 0) {
                dialogs.modal("hide");
                undoTraversal(arrivedAt);
                return;
            }

            //the entry being left, should the user choose to stay on it
            var leftIndex = entryIndex;
            var leftIndexKnown = indexKnown;

            if (arrivedAt != null) {
                entryIndex = arrivedAt;
                indexKnown = true;
            }
            else {
                indexKnown = false;
            }

            var state = parseUrl();

            if (state == null) {
                //back to the bare URL: fall back to the landing tab
                state = { t: canView("dashboard") ? "dashboard" : (activeMainTabKey() || "about") };
            }

            if (!applyState(state)) {
                //Asked about unsaved settings, the user stayed. The screen,
                //and the router with it, is still on the entry that was left;
                //recording it here would overwrite the one arrived at.
                if (applyRefused) {
                    entryIndex = leftIndex;
                    indexKnown = leftIndexKnown;
                    undoTraversal(arrivedAt);
                    return;
                }

                //the URL points at something this user cannot see any more
                currentState = null;
                recordCurrent(true);
                return;
            }

            //applyState() may have corrected the node
            var url = buildUrl(state);

            if (url !== (window.location.pathname + window.location.search))
                replaceEntry(url);
        });
    }

    // ----------------------------------------------------------------- public

    //captured while this file is being evaluated, i.e. before any $(document).ready
    //handler gets a chance to rewrite the address bar, and before js/auth.js
    //consumes the SSO token cookie
    var pendingState = parseUrl();

    if (pendingState == null)
        pendingState = isSsoReturn() ? takeReturnTo() : null;
    else
        stashReturnTo(pendingState); //in case this deep link is about to be logged into with SSO

    return {
        //called once, on document ready, before the session is known
        init: function () {
            installFunctionHooks();
            installDashboardHooks();
            installTabHooks();
            installNodeHooks();
            installPendingNodeHook();
            installTreeObservers();
            installHistoryHook();
        },

        //called at the end of showPageMain(), once the main page and its
        //permission driven tab visibility are in place
        start: function () {
            started = true;

            //a reload keeps history.state, and with it this entry's position
            var resumed = indexOf(window.history.state);

            if (resumed != null)
                entryIndex = resumed;

            indexKnown = true; //this entry is about to be given a position

            var state = pendingState;
            pendingState = null;

            if ((state != null) && applyState(state)) {
                replaceEntry(buildUrl(state));
                stashReturnTo(state); //parked at page load with no owner yet
                return;
            }

            //no usable URL state: record whatever showPageMain landed on
            currentState = null;
            recordCurrent(true);

            //record() leaves the entry alone when the URL is already right
            if (indexOf(window.history.state) == null)
                replaceEntry(window.location.pathname + window.location.search);
        },

        //called when the session ends so a stale view is not recorded
        stop: function () {
            started = false;
            currentState = null;
        },

        //navigates to a state as if the user had clicked their way there
        go: function (state) {
            if (applyState(state))
                pushEntry(buildUrl(state));
        },

        //current state, for the "copy link to this view" button
        current: function () {
            return currentState == null ? captureCurrent() : currentState;
        },

        url: function (state) {
            return window.location.protocol + "//" + window.location.host + buildUrl(state == null ? this.current() : state);
        },

        //lets other modules (global search) record their own view
        record: function (state, forceReplace) {
            record(state, forceReplace);
        },

        //re-reads the view on screen into the current entry, for changes that
        //no hook here can see
        refresh: function () {
            recordCurrent(true);
        },

        //the query logs form as it stands, whether or not its table is up yet
        recordQueryLogsForm: function () {
            if ($("#logsTabListQueryLogs").hasClass("active") && $("#mainPanelTabListLogs").hasClass("active"))
                record(queryLogsFormState(null), true);
        },

        //the node the URL names for the view start() is about to open, if this
        //is that view's selector; js/ux.js keeps selectors where they were
        //across a rebuild, and this is the one thing that outranks that
        pendingNode: function (selectId) {
            if (started || (pendingState == null) || (pendingState.node == null) || (pendingState.node === ""))
                return null;

            var select = nodeSelectFor(pendingState.t);

            return (select != null) && (select.attr("id") === selectId) ? pendingState.node : null;
        },

        isStarted: function () {
            return started;
        },

        //lets showPageMain() skip a default load that would otherwise race
        //with the view the URL asks for
        hasPendingRoute: function () {
            return pendingState != null;
        }
    };
})();

$(function () {
    Router.init();
});
