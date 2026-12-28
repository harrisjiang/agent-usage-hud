import AppKit
import Foundation
import WebKit

let colorIce = NSColor(srgbRed: 0.557, green: 0.773, blue: 0.910, alpha: 1.0)
let colorWarn = NSColor(srgbRed: 0.812, green: 0.627, blue: 0.353, alpha: 1.0)
let colorCrit = NSColor(srgbRed: 0.831, green: 0.416, blue: 0.416, alpha: 1.0)

let providerOrder = ["gemini", "claude", "codex"]
let providerShortLabels: [String: String] = [
    "gemini": "GEM",
    "claude": "CLD",
    "codex": "CDX",
]
let providerFullLabels: [String: String] = [
    "gemini": "Gemini",
    "claude": "Claude",
    "codex": "Codex",
]
let canonicalMiniBarOrder = ["5h", "7d", "ctx", "tpm", "24h", "hit"]

struct BarSegment {
    let key: String
    let state: String
    let dotColor: NSColor
    let text: String
}

struct ProviderBarBlock {
    let provider: String
    let label: String
    let metrics: [BarSegment]
}

final class ProviderMetricMenuPayload: NSObject {
    let provider: String
    let metricKey: String
    init(provider: String, metricKey: String) {
        self.provider = provider
        self.metricKey = metricKey
    }
}

final class FloatingBarPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

final class PillBarView: NSView {
    var blocks: [ProviderBarBlock] = [
        ProviderBarBlock(
            provider: "gemini",
            label: "HUD",
            metrics: [BarSegment(key: "boot", state: "ok", dotColor: colorIce, text: "SYNCING…")]
        ),
    ] {
        didSet { needsDisplay = true }
    }
    var isExpanded: Bool = false {
        didSet { needsDisplay = true }
    }
    var activeProvider: String = "gemini" {
        didSet { needsDisplay = true }
    }
    var isPopoverOpen: Bool = false {
        didSet { needsDisplay = true }
    }

    var onSelectProvider: ((String, NSRect) -> Void)?
    var onToggleExpand: (() -> Void)?
    var onContextMenu: ((NSEvent) -> Void)?
    var onUserMoved: ((NSPoint) -> Void)?

    private let leftPad: CGFloat = 9.0
    private let blockGap: CGFloat = 7.5
    private let labelGap: CGFloat = 5.5
    private let metricGap: CGFloat = 6.5
    private let dotSize: CGFloat = 5.0
    private let dotGap: CGFloat = 4.0
    private let toggleBtnWidth: CGFloat = 22.0

    private var providerHitZones: [(provider: String, rect: NSRect)] = []
    private var expandHitRect: NSRect = .zero

    private var dragStartScreen: NSPoint = .zero
    private var dragStartOrigin: NSPoint = .zero
    private var didDrag: Bool = false

    override var isOpaque: Bool { false }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    private func labelAttributes() -> [NSAttributedString.Key: Any] {
        return [
            .font: NSFont.systemFont(ofSize: 9.5, weight: .bold),
            .foregroundColor: NSColor(srgbRed: 0.620, green: 0.690, blue: 0.780, alpha: 0.88),
        ]
    }

    private func metricAttributes() -> [NSAttributedString.Key: Any] {
        return [
            .font: NSFont.monospacedDigitSystemFont(ofSize: 11.0, weight: .medium),
            .foregroundColor: NSColor(srgbRed: 0.886, green: 0.910, blue: 0.941, alpha: 0.96),
        ]
    }

    private func measureBlockContentWidth(_ block: ProviderBarBlock) -> CGFloat {
        let lblW = ceil(NSAttributedString(string: block.label, attributes: labelAttributes()).size().width)
        var w = lblW + labelGap
        let mAttrs = metricAttributes()
        for (i, m) in block.metrics.enumerated() {
            if i > 0 { w += metricGap }
            let mw = ceil(NSAttributedString(string: m.text, attributes: mAttrs).size().width)
            w += dotSize + dotGap + mw
        }
        return w
    }

    func requiredSize() -> NSSize {
        var width: CGFloat = leftPad
        for (idx, b) in blocks.enumerated() {
            if idx > 0 {
                width += blockGap * 2.0 + 1.0
            }
            width += measureBlockContentWidth(b)
        }
        // Divider + rightmost expand/collapse toggle button
        width += blockGap + 1.0 + toggleBtnWidth
        return NSSize(width: max(120.0, ceil(width)), height: 24.0)
    }

    override func draw(_ dirtyRect: NSRect) {
        super.draw(dirtyRect)
        let insetRect = bounds.insetBy(dx: 0.5, dy: 0.5)
        let bgPath = NSBezierPath(roundedRect: insetRect, xRadius: 5.0, yRadius: 5.0)

        NSColor(srgbRed: 0.043, green: 0.053, blue: 0.075, alpha: 0.94).setFill()
        bgPath.fill()

        NSColor(srgbRed: 0.886, green: 0.910, blue: 0.941, alpha: 0.17).setStroke()
        bgPath.lineWidth = 1.0
        bgPath.stroke()

        let lAttrs = labelAttributes()
        let mAttrs = metricAttributes()
        var zones: [(provider: String, rect: NSRect)] = []
        var curX = leftPad

        for (idx, b) in blocks.enumerated() {
            let zoneStartX = idx == 0 ? 0.0 : curX
            if idx > 0 {
                curX += blockGap
                let divX = floor(curX) + 0.5
                let div = NSBezierPath()
                div.move(to: NSPoint(x: divX, y: 5.5))
                div.line(to: NSPoint(x: divX, y: bounds.height - 5.5))
                NSColor(srgbRed: 0.886, green: 0.910, blue: 0.941, alpha: 0.23).setStroke()
                div.lineWidth = 1.0
                div.stroke()
                curX += 1.0 + blockGap
            }

            let blockStartDrawX = curX
            let contentW = measureBlockContentWidth(b)

            if isPopoverOpen && b.provider == activeProvider {
                let hlRect = NSRect(
                    x: blockStartDrawX - 4.0,
                    y: 2.5,
                    width: contentW + 8.0,
                    height: bounds.height - 5.0
                )
                let hlPath = NSBezierPath(roundedRect: hlRect, xRadius: 3.0, yRadius: 3.0)
                NSColor(srgbRed: 0.886, green: 0.910, blue: 0.941, alpha: 0.08).setFill()
                hlPath.fill()
            }

            let lAttr = NSAttributedString(string: b.label, attributes: lAttrs)
            let lSz = lAttr.size()
            let lW = ceil(lSz.width)
            lAttr.draw(
                in: NSRect(
                    x: curX,
                    y: floor((bounds.height - lSz.height) / 2.0),
                    width: lW + 2.0,
                    height: ceil(lSz.height)
                )
            )
            curX += lW + labelGap

            for (mIdx, seg) in b.metrics.enumerated() {
                if mIdx > 0 {
                    curX += metricGap
                }
                let dotRect = NSRect(
                    x: curX,
                    y: (bounds.height - dotSize) / 2.0,
                    width: dotSize,
                    height: dotSize
                )
                let dotPath = NSBezierPath(ovalIn: dotRect)
                seg.dotColor.setFill()
                dotPath.fill()
                curX += dotSize + dotGap

                let mAttr = NSAttributedString(string: seg.text, attributes: mAttrs)
                let mSz = mAttr.size()
                let mW = ceil(mSz.width)
                mAttr.draw(
                    in: NSRect(
                        x: curX,
                        y: floor((bounds.height - mSz.height) / 2.0),
                        width: mW + 2.0,
                        height: ceil(mSz.height)
                    )
                )
                curX += mW
            }

            let zoneEndX = curX + blockGap
            let zoneLeft = idx == 0 ? 0.0 : zoneStartX + blockGap + 0.5
            zones.append((provider: b.provider, rect: NSRect(x: zoneLeft, y: 0.0, width: max(10.0, zoneEndX - zoneLeft), height: bounds.height)))
        }

        // Divider before expand/collapse button
        curX += blockGap
        let endDivX = floor(curX) + 0.5
        let endDiv = NSBezierPath()
        endDiv.move(to: NSPoint(x: endDivX, y: 5.5))
        endDiv.line(to: NSPoint(x: endDivX, y: bounds.height - 5.5))
        NSColor(srgbRed: 0.886, green: 0.910, blue: 0.941, alpha: 0.23).setStroke()
        endDiv.lineWidth = 1.0
        endDiv.stroke()
        curX += 1.0

        self.providerHitZones = zones
        self.expandHitRect = NSRect(x: curX, y: 0.0, width: bounds.width - curX, height: bounds.height)

        // Draw crisp vector chevron (◂ when collapsed to expand leftward, ▸ when expanded to collapse rightward)
        let cx = expandHitRect.midX
        let cy = bounds.height / 2.0
        let chev = NSBezierPath()
        if isExpanded {
            chev.move(to: NSPoint(x: cx - 2.0, y: cy + 3.6))
            chev.line(to: NSPoint(x: cx + 2.2, y: cy))
            chev.line(to: NSPoint(x: cx - 2.0, y: cy - 3.6))
        } else {
            chev.move(to: NSPoint(x: cx + 2.0, y: cy + 3.6))
            chev.line(to: NSPoint(x: cx - 2.2, y: cy))
            chev.line(to: NSPoint(x: cx + 2.0, y: cy - 3.6))
        }
        NSColor(srgbRed: 0.780, green: 0.835, blue: 0.900, alpha: 0.85).setStroke()
        chev.lineWidth = 1.4
        chev.lineCapStyle = .round
        chev.lineJoinStyle = .round
        chev.stroke()
    }

    func rectForProvider(_ pid: String) -> NSRect {
        if let hit = providerHitZones.first(where: { $0.provider == pid }) {
            return hit.rect
        }
        return NSRect(x: 0, y: 0, width: min(bounds.width, 80.0), height: bounds.height)
    }

    override func mouseDown(with event: NSEvent) {
        guard let win = window else { return }
        dragStartScreen = NSEvent.mouseLocation
        dragStartOrigin = win.frame.origin
        didDrag = false
    }

    override func mouseDragged(with event: NSEvent) {
        guard let win = window else { return }
        let cur = NSEvent.mouseLocation
        let dx = cur.x - dragStartScreen.x
        let dy = cur.y - dragStartScreen.y
        if hypot(dx, dy) > 3.5 {
            didDrag = true
        }
        if didDrag {
            let nextOrigin = NSPoint(x: dragStartOrigin.x + dx, y: dragStartOrigin.y + dy)
            win.setFrameOrigin(nextOrigin)
            onUserMoved?(nextOrigin)
        }
    }

    override func mouseUp(with event: NSEvent) {
        guard !didDrag else { return }
        let pt = convert(event.locationInWindow, from: nil)
        if expandHitRect.contains(pt) {
            onToggleExpand?()
            return
        }
        if let zone = providerHitZones.first(where: { $0.rect.contains(pt) }) {
            onSelectProvider?(zone.provider, zone.rect)
        } else if let first = providerHitZones.first {
            onSelectProvider?(first.provider, first.rect)
        }
    }

    override func rightMouseDown(with event: NSEvent) {
        onContextMenu?(event)
    }
}

enum BarDockMode: String {
    case bottomRight
    case bottomCenter
    case custom
    case hidden
}

final class AppController: NSObject, NSApplicationDelegate, WKScriptMessageHandler, NSPopoverDelegate {
    private let nodePath: String
    private let serverScriptPath: String
    private let appHtmlPath: String
    private let dataDir: String

    private var panel: FloatingBarPanel!
    private var pillView: PillBarView!
    private var statusItem: NSStatusItem!
    private var popover: NSPopover!
    private var webView: WKWebView?
    private var loadedHtmlMtime: Date?

    private var childProcess: Process?
    private var stdinHandle: FileHandle?
    private var stdoutBuffer = Data()
    private var nextWatchId: Int = 1
    private var pendingRpcCallbacks: [Int: (Any) -> Void] = [:]

    private var latestSnapshot: [String: Any]?
    private var latestSnapshotJson: String = "null"
    private var lastSyncDate: Date = Date()
    private var dockMode: BarDockMode = .bottomRight
    private var customMaxX: CGFloat?
    private var customOriginY: CGFloat?

    private var pollTimer: Timer?
    private var tickTimer: Timer?

    init(nodePath: String, serverScriptPath: String, appHtmlPath: String, dataDir: String) {
        self.nodePath = nodePath
        self.serverScriptPath = serverScriptPath
        self.appHtmlPath = appHtmlPath
        self.dataDir = dataDir
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupStatusItem()
        setupBottomBar()
        setupPopover()
        startWatchWorker()

        pollTimer = Timer.scheduledTimer(withTimeInterval: 4.0, repeats: true) { [weak self] _ in
            self?.requestSnapshotPoll()
        }
        tickTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
            self?.refreshBarLabel()
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        pollTimer?.invalidate()
        tickTimer?.invalidate()
        try? stdinHandle?.close()
        if let proc = childProcess, proc.isRunning {
            proc.terminate()
        }
    }

    func popoverDidClose(_ notification: Notification) {
        pillView.isPopoverOpen = false
    }

    private func setupStatusItem() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = statusItem.button {
            if let img = NSImage(systemSymbolName: "chart.pie", accessibilityDescription: "Usage HUD") {
                img.isTemplate = true
                button.image = img
            } else {
                button.title = "HUD"
            }
            button.target = self
            button.action = #selector(handleStatusItemClick(_:))
            button.sendAction(on: [.leftMouseUp, .rightMouseUp])
        }
    }

    @objc private func handleStatusItemClick(_ sender: Any?) {
        guard let ev = NSApp.currentEvent else {
            togglePopoverFromStatusItem()
            return
        }
        if ev.type == .rightMouseUp {
            let menu = buildContextMenu()
            statusItem.menu = menu
            statusItem.button?.performClick(nil)
            statusItem.menu = nil
        } else {
            if dockMode == .hidden {
                togglePopoverFromStatusItem()
            } else {
                let active = currentActiveProvider()
                handleProviderClick(provider: active, rect: pillView.rectForProvider(active))
            }
        }
    }

    private func setupBottomBar() {
        pillView = PillBarView(frame: NSRect(x: 0, y: 0, width: 280, height: 24))
        pillView.onSelectProvider = { [weak self] provider, rect in
            self?.handleProviderClick(provider: provider, rect: rect)
        }
        pillView.onToggleExpand = { [weak self] in
            self?.toggleExpandedMode()
        }
        pillView.onContextMenu = { [weak self] event in
            guard let self = self else { return }
            NSMenu.popUpContextMenu(self.buildContextMenu(), with: event, for: self.pillView)
        }
        pillView.onUserMoved = { [weak self] origin in
            guard let self = self else { return }
            self.dockMode = .custom
            self.customMaxX = origin.x + self.panel.frame.width
            self.customOriginY = origin.y
        }

        panel = FloatingBarPanel(
            contentRect: NSRect(x: 0, y: 0, width: 280, height: 24),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.level = .statusBar
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        panel.contentView = pillView
        repositionPanel()
        panel.orderFrontRegardless()
    }

    private func repositionPanel() {
        guard dockMode != .hidden else {
            panel.orderOut(nil)
            return
        }
        let size = pillView.requiredSize()
        pillView.frame = NSRect(origin: .zero, size: size)

        let screenFrame = (panel.screen ?? NSScreen.main ?? NSScreen.screens.first)?.visibleFrame
            ?? NSRect(x: 0, y: 0, width: 1440, height: 900)

        let origin: NSPoint
        switch dockMode {
        case .bottomRight:
            origin = NSPoint(
                x: max(screenFrame.minX + 8.0, screenFrame.maxX - size.width - 14.0),
                y: screenFrame.minY + 6.0
            )
        case .bottomCenter:
            origin = NSPoint(
                x: max(screenFrame.minX + 8.0, screenFrame.midX - size.width / 2.0),
                y: screenFrame.minY + 6.0
            )
        case .custom:
            let anchorMaxX = customMaxX ?? (screenFrame.maxX - 14.0)
            let anchorY = customOriginY ?? (screenFrame.minY + 6.0)
            origin = NSPoint(
                x: max(screenFrame.minX + 6.0, anchorMaxX - size.width),
                y: anchorY
            )
        case .hidden:
            return
        }

        panel.setFrame(NSRect(origin: origin, size: size), display: true)
        if !panel.isVisible {
            panel.orderFrontRegardless()
        }
    }

    private func setupPopover() {
        popover = NSPopover()
        popover.contentSize = NSSize(width: 410, height: 640)
        popover.behavior = .transient
        popover.animates = true
        popover.appearance = NSAppearance(named: .darkAqua)
        popover.delegate = self
    }

    private func currentHtmlMtime() -> Date? {
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: appHtmlPath) else {
            return nil
        }
        return attrs[.modificationDate] as? Date
    }

    private func ensureWebViewController() -> NSViewController {
        if let vc = popover.contentViewController {
            if let mtime = currentHtmlMtime(), mtime != loadedHtmlMtime {
                reloadWebViewHtml()
            }
            return vc
        }
        let config = WKWebViewConfiguration()
        let contentController = WKUserContentController()
        contentController.add(self, name: "hudRpc")

        let bridgeJs = """
        (function() {
          const origPost = window.postMessage.bind(window);
          window.postMessage = function(msg, targetOrigin) {
            if (msg && msg.jsonrpc === "2.0" && msg.method && !msg.__fromHost) {
              if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.hudRpc) {
                window.webkit.messageHandlers.hudRpc.postMessage(JSON.stringify(msg));
              }
              return;
            }
            return origPost(msg, targetOrigin);
          };
          window.__deliverHudRpc = function(payload) {
            window.dispatchEvent(new MessageEvent("message", { data: payload, source: window }));
          };
        })();
        """
        let script = WKUserScript(source: bridgeJs, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        contentController.addUserScript(script)
        config.userContentController = contentController

        let wv = WKWebView(frame: NSRect(x: 0, y: 0, width: 410, height: 640), configuration: config)
        wv.setValue(false, forKey: "drawsBackground")
        self.webView = wv

        let vc = NSViewController()
        vc.view = wv
        popover.contentViewController = vc
        reloadWebViewHtml()
        return vc
    }

    private func reloadWebViewHtml() {
        guard let wv = webView else { return }
        guard var html = try? String(contentsOfFile: appHtmlPath, encoding: .utf8) else { return }
        loadedHtmlMtime = currentHtmlMtime()
        let safeJson = latestSnapshotJson.replacingOccurrences(of: "</script", with: "<\\/script")
        let initScript = "<script id=\"hud-init\">window.__INITIAL_HUD_SNAPSHOT__=\(safeJson);</script>"
        if let range = html.range(of: "</head>") {
            html.replaceSubrange(range, with: "\(initScript)</head>")
        } else {
            html = initScript + html
        }
        wv.loadHTMLString(html, baseURL: URL(fileURLWithPath: appHtmlPath))
    }

    private func currentActiveProvider() -> String {
        if let ap = latestSnapshot?["activeProvider"] as? String, providerOrder.contains(ap) {
            return ap
        }
        let cfg = latestSnapshot?["config"] as? [String: Any]
        if let ap = cfg?["activeProvider"] as? String, providerOrder.contains(ap) {
            return ap
        }
        return "gemini"
    }

    private func handleProviderClick(provider: String, rect: NSRect) {
        let curActive = currentActiveProvider()
        if popover.isShown && curActive == provider {
            popover.performClose(nil)
            pillView.isPopoverOpen = false
            return
        }

        // Optimistically switch activeProvider so WebView opens directly on the clicked section
        if var snap = latestSnapshot {
            snap["activeProvider"] = provider
            if var cfg = snap["config"] as? [String: Any] {
                cfg["activeProvider"] = provider
                snap["config"] = cfg
            }
            latestSnapshot = snap
            if let snapBytes = try? JSONSerialization.data(withJSONObject: snap),
               let snapStr = String(data: snapBytes, encoding: .utf8)
            {
                latestSnapshotJson = snapStr
            }
        }
        pillView.activeProvider = provider
        sendWatchCommand(op: "update", args: ["activeProvider": provider], completion: nil)

        let hadWv = (webView != nil)
        _ = ensureWebViewController()
        if hadWv {
            pushLatestSnapshotToWebView()
        }

        if popover.isShown {
            popover.positioningRect = rect
            pillView.isPopoverOpen = true
            return
        }

        NSApp.activate(ignoringOtherApps: true)
        pillView.isPopoverOpen = true
        popover.show(relativeTo: rect, of: pillView, preferredEdge: .maxY)
    }

    private func toggleExpandedMode() {
        let nextVal = !currentMiniBarExpanded()
        if var snap = latestSnapshot, var cfg = snap["config"] as? [String: Any] {
            cfg["miniBarExpanded"] = nextVal
            snap["config"] = cfg
            latestSnapshot = snap
            refreshBarLabel()
        }
        sendWatchCommand(op: "update", args: ["miniBarExpanded": nextVal], completion: nil)
    }

    private func togglePopoverFromStatusItem() {
        if popover.isShown {
            popover.performClose(nil)
            pillView.isPopoverOpen = false
            return
        }
        guard let btn = statusItem.button else { return }
        let hadWv = (webView != nil)
        _ = ensureWebViewController()
        if hadWv {
            pushLatestSnapshotToWebView()
        }
        NSApp.activate(ignoringOtherApps: true)
        pillView.isPopoverOpen = true
        popover.show(relativeTo: btn.bounds, of: btn, preferredEdge: .minY)
    }

    private func pushLatestSnapshotToWebView() {
        guard let snap = latestSnapshot else { return }
        let notif: [String: Any] = [
            "jsonrpc": "2.0",
            "method": "ui/notifications/tool-result",
            "params": [
                "content": [["type": "text", "text": "ok"]],
                "structuredContent": snap,
            ],
        ]
        sendRpcToWebView(notif)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "hudRpc",
              let raw = message.body as? String,
              let data = raw.data(using: .utf8),
              let rpc = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let method = rpc["method"] as? String
        else { return }

        let rpcId = rpc["id"]

        if method == "ui/initialize" {
            let resp: [String: Any] = [
                "jsonrpc": "2.0",
                "id": rpcId ?? 0,
                "result": [
                    "protocolVersion": "2026-01-26",
                    "hostInfo": ["name": "UsageHudBar", "version": "2.0.0"],
                    "hostCapabilities": ["serverTools": [String: Any]()],
                    "hostContext": [
                        "theme": "dark",
                        "platform": "desktop",
                        "displayMode": "inline",
                    ],
                ],
            ]
            sendRpcToWebView(resp)
            if let snap = latestSnapshot {
                let notif: [String: Any] = [
                    "jsonrpc": "2.0",
                    "method": "ui/notifications/tool-result",
                    "params": [
                        "content": [["type": "text", "text": "ok"]],
                        "structuredContent": snap,
                    ],
                ]
                sendRpcToWebView(notif)
            }
            return
        }

        if method == "tools/call",
           let params = rpc["params"] as? [String: Any],
           let toolName = params["name"] as? String
        {
            if toolName == "poll_usage" {
                sendWatchCommand(op: "poll", args: nil) { [weak self] resultData in
                    let resp: [String: Any] = [
                        "jsonrpc": "2.0",
                        "id": rpcId ?? 0,
                        "result": [
                            "content": [["type": "text", "text": "ok"]],
                            "structuredContent": resultData,
                        ],
                    ]
                    self?.sendRpcToWebView(resp)
                }
            } else if toolName == "update_calibration" {
                let args = params["arguments"] as? [String: Any] ?? [:]
                sendWatchCommand(op: "update", args: args) { [weak self] resultData in
                    let resp: [String: Any] = [
                        "jsonrpc": "2.0",
                        "id": rpcId ?? 0,
                        "result": [
                            "content": [["type": "text", "text": "ok"]],
                            "structuredContent": resultData,
                        ],
                    ]
                    self?.sendRpcToWebView(resp)
                }
            }
        }
    }

    private func sendRpcToWebView(_ obj: [String: Any]) {
        guard let wv = webView,
              let jsonData = try? JSONSerialization.data(withJSONObject: obj),
              let jsonStr = String(data: jsonData, encoding: .utf8)
        else { return }
        wv.evaluateJavaScript("window.__deliverHudRpc && window.__deliverHudRpc(\(jsonStr));", completionHandler: nil)
    }

    private func startWatchWorker() {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: nodePath)
        proc.arguments = [serverScriptPath, "--watch", "--data_dir=\(dataDir)"]

        let inPipe = Pipe()
        let outPipe = Pipe()
        proc.standardInput = inPipe
        proc.standardOutput = outPipe
        proc.standardError = FileHandle.nullDevice

        self.stdinHandle = inPipe.fileHandleForWriting
        self.childProcess = proc

        outPipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let chunk = handle.availableData
            if chunk.isEmpty { return }
            DispatchQueue.main.async {
                self?.consumeStdoutChunk(chunk)
            }
        }

        do {
            try proc.run()
            requestSnapshotPoll()
        } catch {
            pillView.blocks = [
                ProviderBarBlock(
                    provider: "gemini",
                    label: "ERR",
                    metrics: [BarSegment(key: "err", state: "crit", dotColor: colorCrit, text: "NODE NOT FOUND")]
                ),
            ]
            repositionPanel()
        }
    }

    private func consumeStdoutChunk(_ chunk: Data) {
        stdoutBuffer.append(chunk)
        let newline = UInt8(ascii: "\n")
        while let idx = stdoutBuffer.firstIndex(of: newline) {
            let lineData = stdoutBuffer.subdata(in: 0..<idx)
            stdoutBuffer.removeSubrange(0...idx)
            guard !lineData.isEmpty,
                  let msg = (try? JSONSerialization.jsonObject(with: lineData)) as? [String: Any],
                  let snap = msg["data"] as? [String: Any]
            else { continue }

            self.latestSnapshot = snap
            if let snapBytes = try? JSONSerialization.data(withJSONObject: snap),
               let snapStr = String(data: snapBytes, encoding: .utf8)
            {
                self.latestSnapshotJson = snapStr
            }
            self.lastSyncDate = Date()
            self.refreshBarLabel()
            if self.popover.isShown {
                self.pushLatestSnapshotToWebView()
            }

            if let idNum = msg["id"] as? NSNumber, let cb = pendingRpcCallbacks.removeValue(forKey: idNum.intValue) {
                cb(snap)
            }
        }
    }

    private func requestSnapshotPoll() {
        sendWatchCommand(op: "poll", args: nil, completion: nil)
    }

    private func sendWatchCommand(op: String, args: [String: Any]?, completion: ((Any) -> Void)?) {
        guard let handle = stdinHandle else { return }
        let id = nextWatchId
        nextWatchId += 1
        if let completion = completion {
            pendingRpcCallbacks[id] = completion
        }
        var payload: [String: Any] = ["id": id, "op": op]
        if let args = args {
            payload["args"] = args
        }
        if let bytes = try? JSONSerialization.data(withJSONObject: payload) {
            var line = bytes
            line.append(UInt8(ascii: "\n"))
            try? handle.write(contentsOf: line)
        }
    }

    private func currentEnabledProviders() -> [String] {
        let cfg = latestSnapshot?["config"] as? [String: Any]
        if let raw = cfg?["enabledProviders"] as? [String] {
            let set = Set(raw)
            let ordered = providerOrder.filter { set.contains($0) }
            if !ordered.isEmpty { return ordered }
        }
        return providerOrder
    }

    private func currentMiniBarExpanded() -> Bool {
        let cfg = latestSnapshot?["config"] as? [String: Any]
        return (cfg?["miniBarExpanded"] as? Bool) ?? false
    }

    private func currentMiniBarShowReset() -> Bool {
        let cfg = latestSnapshot?["config"] as? [String: Any]
        return (cfg?["miniBarShowReset"] as? Bool) ?? true
    }

    private func currentProviderItems(_ pid: String) -> [String] {
        let cfg = latestSnapshot?["config"] as? [String: Any]
        let provs = cfg?["providers"] as? [String: Any]
        let pCfg = provs?[pid] as? [String: Any]
        if let raw = pCfg?["miniBarItems"] as? [String] {
            let set = Set(raw)
            let ordered = canonicalMiniBarOrder.filter { set.contains($0) }
            if !ordered.isEmpty { return ordered }
        }
        return pid == "gemini" ? ["7d", "ctx", "tpm"] : ["5h", "7d", "ctx"]
    }

    private func refreshBarLabel() {
        guard let snap = latestSnapshot else { return }
        let elapsed = Date().timeIntervalSince(lastSyncDate)
        let built = buildProviderBlocks(snap: snap, elapsed: elapsed)
        guard !built.isEmpty else { return }

        let oldWidth = pillView.requiredSize().width
        pillView.isExpanded = currentMiniBarExpanded()
        pillView.activeProvider = currentActiveProvider()
        pillView.blocks = built
        let newWidth = pillView.requiredSize().width
        if abs(newWidth - oldWidth) > 1.0 {
            repositionPanel()
        }
    }

    private func buildContextMenu() -> NSMenu {
        let cfg = latestSnapshot?["config"] as? [String: Any]
        let isZh = (cfg?["lang"] as? String) == "zh"
        let enabledProvs = Set(currentEnabledProviders())
        let expanded = currentMiniBarExpanded()
        let showReset = currentMiniBarShowReset()

        let menu = NSMenu()
        menu.autoenablesItems = false

        for pid in providerOrder {
            let pName = providerFullLabels[pid] ?? pid
            let item = NSMenuItem(
                title: isZh ? "打开 \(pName) 详情面板" : "Open \(pName) Details",
                action: #selector(menuOpenProvider(_:)),
                keyEquivalent: ""
            )
            item.target = self
            item.representedObject = pid
            menu.addItem(item)
        }

        menu.addItem(.separator())

        let expandItem = NSMenuItem(
            title: isZh ? "展开长条模式 (显示全部所选指标)" : "Expanded Long-Bar Mode (Show All Selected)",
            action: #selector(menuToggleExpand),
            keyEquivalent: ""
        )
        expandItem.target = self
        expandItem.state = expanded ? .on : .off
        menu.addItem(expandItem)

        let provHeader = NSMenuItem(
            title: isZh ? "监控的模型区块" : "Monitored Providers",
            action: nil,
            keyEquivalent: ""
        )
        provHeader.isEnabled = false
        menu.addItem(provHeader)

        for pid in providerOrder {
            let pName = providerFullLabels[pid] ?? pid
            let short = providerShortLabels[pid] ?? pid.uppercased()
            let item = NSMenuItem(
                title: "\(pName) (\(short))",
                action: #selector(menuToggleProvider(_:)),
                keyEquivalent: ""
            )
            item.target = self
            item.representedObject = pid
            let isChecked = enabledProvs.contains(pid)
            item.state = isChecked ? .on : .off
            if isChecked && enabledProvs.count <= 1 {
                item.isEnabled = false
            }
            menu.addItem(item)
        }

        menu.addItem(.separator())

        let metricDefs: [(String, String, String)] = [
            ("5h", "5H Quota (%)", "5H 窗口额度 (%)"),
            ("7d", "7D Quota (%)", "7D 周额度 (%)"),
            ("ctx", "Max Session CTX", "最大会话上下文 (CTX)"),
            ("tpm", "5m Live TPM", "近 5m 实时速率 (TPM)"),
            ("24h", "24H Weighted Usage", "近 24H 折算消耗"),
            ("hit", "Cache Hit Rate (%)", "缓冲命中率 (HIT %)"),
        ]

        for pid in providerOrder {
            let pName = providerFullLabels[pid] ?? pid
            let parentItem = NSMenuItem(
                title: isZh ? "\(pName) 长条显示项" : "\(pName) Long-Bar Metrics",
                action: nil,
                keyEquivalent: ""
            )
            let sub = NSMenu()
            sub.autoenablesItems = false
            let activeMetrics = Set(currentProviderItems(pid))

            for (key, enLabel, zhLabel) in metricDefs {
                let mItem = NSMenuItem(
                    title: isZh ? zhLabel : enLabel,
                    action: #selector(menuToggleProviderMetric(_:)),
                    keyEquivalent: ""
                )
                mItem.target = self
                mItem.representedObject = ProviderMetricMenuPayload(provider: pid, metricKey: key)
                let isOn = activeMetrics.contains(key)
                mItem.state = isOn ? .on : .off
                if isOn && activeMetrics.count <= 1 {
                    mItem.isEnabled = false
                }
                sub.addItem(mItem)
            }
            parentItem.submenu = sub
            menu.addItem(parentItem)
        }

        let resetToggle = NSMenuItem(
            title: isZh ? "长条模式显示重置倒计时 (· 3d12h)" : "Show Reset Countdown in Long Bar",
            action: #selector(menuToggleShowReset),
            keyEquivalent: ""
        )
        resetToggle.target = self
        resetToggle.state = showReset ? .on : .off
        menu.addItem(resetToggle)

        menu.addItem(.separator())

        let rightItem = NSMenuItem(
            title: isZh ? "停靠：屏幕右下角" : "Dock: Bottom Right",
            action: #selector(menuDockBottomRight),
            keyEquivalent: ""
        )
        rightItem.target = self
        rightItem.state = dockMode == .bottomRight ? .on : .off
        menu.addItem(rightItem)

        let centerItem = NSMenuItem(
            title: isZh ? "停靠：屏幕底部居中" : "Dock: Bottom Center",
            action: #selector(menuDockBottomCenter),
            keyEquivalent: ""
        )
        centerItem.target = self
        centerItem.state = dockMode == .bottomCenter ? .on : .off
        menu.addItem(centerItem)

        let hideItem = NSMenuItem(
            title: isZh ? "隐藏底部条（仅保留顶部菜单栏图标）" : "Hide Bottom Bar (Menu Bar Only)",
            action: #selector(menuHideBottomBar),
            keyEquivalent: ""
        )
        hideItem.target = self
        hideItem.state = dockMode == .hidden ? .on : .off
        menu.addItem(hideItem)

        menu.addItem(.separator())

        let quitItem = NSMenuItem(
            title: isZh ? "退出迷你状态条" : "Quit Usage HUD Bar",
            action: #selector(menuQuit),
            keyEquivalent: "q"
        )
        quitItem.target = self
        menu.addItem(quitItem)
        return menu
    }

    @objc private func menuOpenProvider(_ sender: NSMenuItem) {
        guard let pid = sender.representedObject as? String else { return }
        if dockMode == .hidden {
            sendWatchCommand(op: "update", args: ["activeProvider": pid], completion: nil)
            if !popover.isShown {
                togglePopoverFromStatusItem()
            }
        } else {
            let cur = currentActiveProvider()
            if popover.isShown && cur == pid { return }
            handleProviderClick(provider: pid, rect: pillView.rectForProvider(pid))
        }
    }

    @objc private func menuToggleExpand() {
        toggleExpandedMode()
    }

    @objc private func menuToggleProvider(_ sender: NSMenuItem) {
        guard let pid = sender.representedObject as? String else { return }
        var set = Set(currentEnabledProviders())
        if set.contains(pid) {
            if set.count <= 1 { return }
            set.remove(pid)
        } else {
            set.insert(pid)
        }
        let ordered = providerOrder.filter { set.contains($0) }
        sendWatchCommand(op: "update", args: ["enabledProviders": ordered], completion: nil)
    }

    @objc private func menuToggleProviderMetric(_ sender: NSMenuItem) {
        guard let payload = sender.representedObject as? ProviderMetricMenuPayload else { return }
        var set = Set(currentProviderItems(payload.provider))
        if set.contains(payload.metricKey) {
            if set.count <= 1 { return }
            set.remove(payload.metricKey)
        } else {
            set.insert(payload.metricKey)
        }
        let ordered = canonicalMiniBarOrder.filter { set.contains($0) }
        sendWatchCommand(
            op: "update",
            args: ["provider": payload.provider, "miniBarItems": ordered],
            completion: nil
        )
    }

    @objc private func menuToggleShowReset() {
        let nextVal = !currentMiniBarShowReset()
        sendWatchCommand(op: "update", args: ["miniBarShowReset": nextVal], completion: nil)
    }

    @objc private func menuDockBottomRight() {
        dockMode = .bottomRight
        repositionPanel()
    }

    @objc private func menuDockBottomCenter() {
        dockMode = .bottomCenter
        repositionPanel()
    }

    @objc private func menuHideBottomBar() {
        dockMode = dockMode == .hidden ? .bottomRight : .hidden
        repositionPanel()
    }

    @objc private func menuQuit() {
        NSApp.terminate(nil)
    }
}

func fmtTokensGlobal(_ val: Double) -> String {
    if val >= 1_000_000 { return String(format: "%.2fM", val / 1_000_000.0) }
    if val >= 1_000 { return String(format: "%.1fk", val / 1_000.0) }
    return String(format: "%.0f", val)
}

func fmtCountdownGlobal(_ baseSec: Any?, elapsed: Double, isZh: Bool) -> String {
    guard let num = (baseSec as? NSNumber)?.doubleValue else { return isZh ? "空闲" : "IDLE" }
    let rem = max(0, Int((num - elapsed).rounded()))
    if rem <= 0 { return isZh ? "重置中" : "0m" }
    let d = rem / 86400
    let h = (rem % 86400) / 3600
    let m = (rem % 3600) / 60
    if d > 0 { return "\(d)d\(String(format: "%02d", h))h" }
    if h > 0 { return "\(h)h\(String(format: "%02d", m))m" }
    return "\(max(1, m))m"
}

func buildSingleProviderSegments(
    pid: String,
    pSnap: [String: Any],
    pCfg: [String: Any]?,
    isZh: Bool,
    isExpanded: Bool,
    showReset: Bool,
    elapsed: Double
) -> [BarSegment] {
    guard let w5 = pSnap["window5h"] as? [String: Any],
          let w7 = pSnap["window7d"] as? [String: Any]
    else { return [] }

    let defaultMode = pid == "gemini" ? "enterprise" : "consumer"
    let isEnt = ((pCfg?["planMode"] as? String) ?? defaultMode) == "enterprise"

    let pct7 = (w7["quotaPct"] as? NSNumber)?.doubleValue ?? 0.0
    let pct5 = (w5["quotaPct"] as? NSNumber)?.doubleValue ?? 0.0
    let monthly = pSnap["monthlyQuota"] as? [String: Any]

    // Default Mini Mode: quota percentages ONLY (MO for monthly allowance; 7D for enterprise; 5H + 7D for dual-window)
    if !isExpanded {
        if let mq = monthly {
            let moPct = (mq["usedPct"] as? NSNumber)?.doubleValue ?? 0.0
            let moInt = (mq["usedPctInt"] as? NSNumber)?.intValue ?? Int(moPct.rounded())
            let stMo = moPct >= 95.0 ? "crit" : (moPct >= 80.0 ? "warn" : "ok")
            let dotMo = stMo == "crit" ? colorCrit : (stMo == "warn" ? colorWarn : colorIce)
            return [BarSegment(key: "mo", state: stMo, dotColor: dotMo, text: "MO \(moInt)%")]
        }
        var mini: [BarSegment] = []
        if !isEnt {
            let st5 = pct5 >= 95.0 ? "crit" : (pct5 >= 80.0 ? "warn" : "ok")
            let dot5 = st5 == "crit" ? colorCrit : (st5 == "warn" ? colorWarn : colorIce)
            mini.append(BarSegment(key: "5h", state: st5, dotColor: dot5, text: String(format: "5H %.0f%%", pct5.rounded())))
        }
        let st7 = pct7 >= 95.0 ? "crit" : (pct7 >= 80.0 ? "warn" : "ok")
        let dot7 = st7 == "crit" ? colorCrit : (st7 == "warn" ? colorWarn : colorIce)
        mini.append(BarSegment(key: "7d", state: st7, dotColor: dot7, text: String(format: "7D %.0f%%", pct7.rounded())))
        return mini
    }

    let w5m = pSnap["window5m"] as? [String: Any]
    let w24 = pSnap["window24h"] as? [String: Any]
    let active = pSnap["activeSession"] as? [String: Any]
    let ctxTokens = (active?["contextWindowTokens"] as? NSNumber)?.doubleValue ?? 0.0
    let warnCtx = (pSnap["warnCtx"] as? NSNumber)?.doubleValue ?? 220_000.0
    let critCtx = (pSnap["critCtx"] as? NSNumber)?.doubleValue ?? 340_000.0
    let tpm5m = (w5m?["tpm"] as? NSNumber)?.doubleValue ?? 0.0
    let eff24 = (w24?["effectiveTokens"] as? NSNumber)?.doubleValue ?? 0.0
    let hitRate = isEnt
        ? ((w24?["cacheHitRate"] as? NSNumber)?.doubleValue ?? 0.0)
        : ((w5["cacheHitRate"] as? NSNumber)?.doubleValue ?? 0.0)
    let hitTurns = isEnt
        ? ((w24?["turns"] as? NSNumber)?.intValue ?? 0)
        : ((w5["turns"] as? NSNumber)?.intValue ?? 0)

    let rst7 = fmtCountdownGlobal(w7["nextReleaseInSec"], elapsed: elapsed, isZh: isZh)
    let rst5 = fmtCountdownGlobal(w5["nextReleaseInSec"], elapsed: elapsed, isZh: isZh)

    let items: [String]
    if let raw = pCfg?["miniBarItems"] as? [String] {
        let set = Set(raw)
        let ordered = canonicalMiniBarOrder.filter { set.contains($0) }
        items = ordered.isEmpty ? (isEnt ? ["7d", "ctx", "tpm"] : ["5h", "7d", "ctx"]) : ordered
    } else {
        items = isEnt ? ["7d", "ctx", "tpm"] : ["5h", "7d", "ctx"]
    }

    var built: [BarSegment] = []
    var addedMo = false
    for key in items {
        if let mq = monthly, (key == "5h" || key == "7d") {
            if !addedMo {
                addedMo = true
                let moPct = (mq["usedPct"] as? NSNumber)?.doubleValue ?? 0.0
                let st = moPct >= 95.0 ? "crit" : (moPct >= 80.0 ? "warn" : "ok")
                let dot = st == "crit" ? colorCrit : (st == "warn" ? colorWarn : colorIce)
                let rstMo = fmtCountdownGlobal(mq["nextReleaseInSec"], elapsed: elapsed, isZh: isZh)
                let txt = showReset
                    ? String(format: "MO %.1f%% · %@", moPct, rstMo)
                    : String(format: "MO %.1f%%", moPct)
                built.append(BarSegment(key: "mo", state: st, dotColor: dot, text: txt))
            }
            continue
        }
        switch key {
        case "5h":
            let st = pct5 >= 95.0 ? "crit" : (pct5 >= 80.0 ? "warn" : "ok")
            let dot = st == "crit" ? colorCrit : (st == "warn" ? colorWarn : colorIce)
            let txt = showReset
                ? String(format: "5H %.1f%% · %@", pct5, rst5)
                : String(format: "5H %.1f%%", pct5)
            built.append(BarSegment(key: "5h", state: st, dotColor: dot, text: txt))
        case "7d":
            let st = pct7 >= 95.0 ? "crit" : (pct7 >= 80.0 ? "warn" : "ok")
            let dot = st == "crit" ? colorCrit : (st == "warn" ? colorWarn : colorIce)
            let txt = showReset
                ? String(format: "7D %.1f%% · %@", pct7, rst7)
                : String(format: "7D %.1f%%", pct7)
            built.append(BarSegment(key: "7d", state: st, dotColor: dot, text: txt))
        case "ctx":
            let st = ctxTokens >= critCtx ? "crit" : (ctxTokens >= warnCtx ? "warn" : "ok")
            let dot = st == "crit" ? colorCrit : (st == "warn" ? colorWarn : colorIce)
            let ctxWord = isZh ? "上下文" : "CTX"
            built.append(BarSegment(key: "ctx", state: st, dotColor: dot, text: String(format: "%@ %@", ctxWord, fmtTokensGlobal(ctxTokens))))
        case "tpm":
            let st = tpm5m >= 2_500_000 ? "crit" : (tpm5m >= 1_500_000 ? "warn" : "ok")
            let dot = st == "crit" ? colorCrit : (st == "warn" ? colorWarn : colorIce)
            built.append(BarSegment(key: "tpm", state: st, dotColor: dot, text: String(format: "TPM %@", fmtTokensGlobal(tpm5m))))
        case "24h":
            built.append(BarSegment(key: "24h", state: "ok", dotColor: colorIce, text: String(format: "24H %@", fmtTokensGlobal(eff24))))
        case "hit":
            let st = (hitTurns > 0 && hitRate < 50.0) ? "warn" : "ok"
            let dot = st == "warn" ? colorWarn : colorIce
            let hitWord = isZh ? "缓冲" : "HIT"
            built.append(BarSegment(key: "hit", state: st, dotColor: dot, text: String(format: "%@ %.0f%%", hitWord, hitRate)))
        default:
            break
        }
    }
    return built
}

func buildProviderBlocks(snap: [String: Any], elapsed: Double) -> [ProviderBarBlock] {
    let cfg = snap["config"] as? [String: Any]
    let isZh = (cfg?["lang"] as? String) == "zh"
    let isExpanded = (cfg?["miniBarExpanded"] as? Bool) ?? false
    let showReset = (cfg?["miniBarShowReset"] as? Bool) ?? true

    let enabled: [String]
    if let raw = cfg?["enabledProviders"] as? [String] {
        let set = Set(raw)
        let ordered = providerOrder.filter { set.contains($0) }
        enabled = ordered.isEmpty ? providerOrder : ordered
    } else {
        enabled = providerOrder
    }

    let provSnaps = snap["providers"] as? [String: Any]
    let provCfgs = cfg?["providers"] as? [String: Any]

    var blocks: [ProviderBarBlock] = []
    for pid in enabled {
        guard let pSnap = (provSnaps?[pid] as? [String: Any]) ?? (pid == "gemini" ? snap : nil) else {
            continue
        }
        let pCfg = provCfgs?[pid] as? [String: Any]
        let segs = buildSingleProviderSegments(
            pid: pid,
            pSnap: pSnap,
            pCfg: pCfg,
            isZh: isZh,
            isExpanded: isExpanded,
            showReset: showReset,
            elapsed: elapsed
        )
        if !segs.isEmpty {
            blocks.append(
                ProviderBarBlock(
                    provider: pid,
                    label: providerShortLabels[pid] ?? pid.uppercased(),
                    metrics: segs
                )
            )
        }
    }
    return blocks
}

func parseArg(_ prefix: String) -> String? {
    for arg in CommandLine.arguments.dropFirst() {
        if arg.hasPrefix(prefix) {
            return String(arg.dropFirst(prefix.count))
        }
    }
    return nil
}

func resolveNodeBinary() -> String {
    if let explicit = parseArg("--node="), FileManager.default.isExecutableFile(atPath: explicit) {
        return explicit
    }
    let candidates = [
        "/opt/homebrew/bin/node",
        "/usr/local/bin/node",
        (NSHomeDirectory() as NSString).appendingPathComponent(".nvm/current/bin/node"),
    ]
    for c in candidates where FileManager.default.isExecutableFile(atPath: c) {
        return c
    }
    return "/usr/bin/env"
}

let home = NSHomeDirectory()
if CommandLine.arguments.contains("--self_test_bar") {
    let providersMock: [String: Any] = [
        "gemini": [
            "warnCtx": 220_000.0,
            "critCtx": 340_000.0,
            "window5h": ["quotaPct": 15.0, "nextReleaseInSec": 7200],
            "window7d": ["quotaPct": 22.1, "nextReleaseInSec": 302400],
            "window5m": ["tpm": 2_600_000.0],
            "activeSession": ["contextWindowTokens": 280_000.0],
        ],
        "claude": [
            "warnCtx": 150_000.0,
            "critCtx": 185_000.0,
            "window5h": ["quotaPct": 12.4, "nextReleaseInSec": 7200],
            "window7d": ["quotaPct": 84.0, "nextReleaseInSec": 345600],
            "window5m": ["tpm": 50_000.0],
            "activeSession": ["contextWindowTokens": 160_000.0],
        ],
        "codex": [
            "warnCtx": 160_000.0,
            "critCtx": 220_000.0,
            "window5h": ["quotaPct": 4.0, "nextReleaseInSec": 5400],
            "window7d": ["quotaPct": 9.2, "nextReleaseInSec": 432000],
            "window5m": ["tpm": 10_000.0],
            "activeSession": ["contextWindowTokens": 95_000.0],
        ],
    ]
    let provCfgMock: [String: Any] = [
        "gemini": ["planMode": "enterprise", "miniBarItems": ["7d", "ctx", "tpm"]],
        "claude": ["planMode": "consumer", "miniBarItems": ["5h", "7d", "ctx"]],
        "codex": ["planMode": "consumer", "miniBarItems": ["5h", "7d", "ctx"]],
    ]

    let miniSnap: [String: Any] = [
        "providers": providersMock,
        "config": [
            "lang": "en",
            "enabledProviders": ["gemini", "claude", "codex"],
            "miniBarExpanded": false,
            "miniBarShowReset": true,
            "providers": provCfgMock,
        ],
    ]
    let expSnap: [String: Any] = [
        "providers": providersMock,
        "config": [
            "lang": "en",
            "enabledProviders": ["gemini", "claude", "codex"],
            "miniBarExpanded": true,
            "miniBarShowReset": true,
            "providers": provCfgMock,
        ],
    ]

    func serializeBlocks(_ arr: [ProviderBarBlock]) -> [[String: Any]] {
        return arr.map { b in
            [
                "provider": b.provider,
                "label": b.label,
                "metrics": b.metrics.map { ["key": $0.key, "state": $0.state, "text": $0.text] },
            ]
        }
    }

    let monthlyCodexProviders: [String: Any] = [
        "codex": [
            "warnCtx": 160_000.0,
            "critCtx": 220_000.0,
            "window5h": ["quotaPct": 2.5, "nextReleaseInSec": 5400],
            "window7d": ["quotaPct": 7.0, "nextReleaseInSec": 432000],
            "window5m": ["tpm": 10_000.0],
            "activeSession": ["contextWindowTokens": 95_000.0],
            "monthlyQuota": [
                "official": true,
                "usedPct": 4.5,
                "usedPctInt": 4,
                "remainingPct": 96,
                "nextReleaseInSec": 345600,
            ],
        ],
    ]
    let monthlyMiniSnap: [String: Any] = [
        "providers": monthlyCodexProviders,
        "config": [
            "lang": "en",
            "enabledProviders": ["codex"],
            "miniBarExpanded": false,
            "miniBarShowReset": true,
            "providers": provCfgMock,
        ],
    ]
    let monthlyExpSnap: [String: Any] = [
        "providers": monthlyCodexProviders,
        "config": [
            "lang": "en",
            "enabledProviders": ["codex"],
            "miniBarExpanded": true,
            "miniBarShowReset": true,
            "providers": provCfgMock,
        ],
    ]

    let result: [String: Any] = [
        "mini": serializeBlocks(buildProviderBlocks(snap: miniSnap, elapsed: 0.0)),
        "expanded": serializeBlocks(buildProviderBlocks(snap: expSnap, elapsed: 0.0)),
        "monthlyMini": serializeBlocks(buildProviderBlocks(snap: monthlyMiniSnap, elapsed: 0.0)),
        "monthlyExpanded": serializeBlocks(buildProviderBlocks(snap: monthlyExpSnap, elapsed: 0.0)),
    ]
    if let data = try? JSONSerialization.data(withJSONObject: result),
       let out = String(data: data, encoding: .utf8)
    {
        print(out)
    }
    exit(0)
}

let defaultRoot = (home as NSString).appendingPathComponent(".gemini/config/plugins/usage-hud")
let serverScript = parseArg("--server=") ?? (defaultRoot as NSString).appendingPathComponent("bin/server.mjs")
let appHtml = parseArg("--html=") ?? (defaultRoot as NSString).appendingPathComponent("dist/app.html")
let dataDir = parseArg("--data_dir=") ?? (defaultRoot as NSString).appendingPathComponent(".data")
let nodeBin = resolveNodeBinary()

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let controller = AppController(
    nodePath: nodeBin,
    serverScriptPath: serverScript,
    appHtmlPath: appHtml,
    dataDir: dataDir
)
app.delegate = controller

signal(SIGTERM, SIG_IGN)
let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
termSource.setEventHandler {
    NSApp.terminate(nil)
}
termSource.resume()

app.run()
