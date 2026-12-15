import { useMemo, useRef, useState } from 'react'

const NODE_W = 178
const FRAME_H = 98
const COL_GAP = 268
const ROW_GAP = 172
const PAD_X = 48
const PAD_Y = 44

function safePathFromUrl(url) {
  try {
    const u = new URL(url)
    let p = u.pathname || '/'
    if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1)
    return u.search ? `${p}${u.search}` : p
  } catch {
    return '/'
  }
}

export default function AgentActionGraph({ suite, filteredGroups, onSelectCase }) {
  const containerRef = useRef(null)
  const [zoom, setZoom] = useState(0.92)
  const [pan, setPan] = useState({ x: 20, y: 20 })
  const [dragging, setDragging] = useState(false)
  const [selectedPath, setSelectedPath] = useState(null)
  const dragOrigin = useRef({ x: 0, y: 0, panX: 0, panY: 0 })

  const rootPath = useMemo(() => safePathFromUrl(suite?.targetUrl || '/'), [suite?.targetUrl])

  const graph = useMemo(() => {
    const nodeMap = new Map()
    const edgeMap = new Map()

    function ensureNode(path, depthHint) {
      if (!nodeMap.has(path)) {
        nodeMap.set(path, {
          path,
          depth: Math.min(3, Math.max(0, depthHint)),
          title: path,
          screenshot: '',
          httpStatus: 200,
          testList: [],
          failCount: 0,
          passCount: 0,
        })
      }
      return nodeMap.get(path)
    }

    ensureNode(rootPath, 0)

    for (const g of filteredGroups || []) {
      for (const tc of g.testCases || []) {
        const targetPath = safePathFromUrl(tc.targetUrl)
        const chain = tc.visitedPages?.length ? [...tc.visitedPages] : (targetPath === rootPath ? [rootPath] : [rootPath, targetPath])
        if (chain[0] !== rootPath) chain.unshift(rootPath)

        chain.forEach((p, idx) => {
          const node = ensureNode(p, idx)
          if (tc.preview?.screenshotDataUrl && !node.screenshot && idx === chain.length - 1) {
            node.screenshot = tc.preview.screenshotDataUrl
          }
          if (tc.preview?.pageTitle && idx === chain.length - 1) {
            node.title = tc.preview.pageTitle
          }
          if (tc.preview?.httpStatus && idx === chain.length - 1) {
            node.httpStatus = tc.preview.httpStatus
          }
          if (idx === chain.length - 1) {
            node.testList.push(tc)
            if (tc.status === 'FAILED') node.failCount += 1
            else if (tc.status === 'PASSED') node.passCount += 1
          }
          if (idx > 0) {
            const from = chain[idx - 1]
            const key = `${from}->${p}`
            if (!edgeMap.has(key)) {
              edgeMap.set(key, { from, to: p, hasFail: tc.status === 'FAILED' })
            } else if (tc.status === 'FAILED') {
              edgeMap.get(key).hasFail = true
            }
          }
        })
      }
    }

    const columns = [[], [], [], []]
    for (const node of nodeMap.values()) {
      columns[Math.min(3, node.depth)].push(node)
    }
    const maxRows = Math.max(1, ...columns.map(c => c.length))
    const worldH = Math.max(360, PAD_Y * 2 + maxRows * ROW_GAP)
    const worldW = Math.max(540, PAD_X * 2 + columns.filter(c => c.length > 0).length * COL_GAP)

    columns.forEach((col, cIdx) => {
      const colSpan = col.length * ROW_GAP
      const startY = Math.max(PAD_Y, (worldH - colSpan) / 2 + 12)
      col.forEach((node, rIdx) => {
        node.x = PAD_X + cIdx * COL_GAP
        node.y = startY + rIdx * ROW_GAP
      })
    })

    const edges = Array.from(edgeMap.values()).map(e => {
      const fromNode = nodeMap.get(e.from)
      const toNode = nodeMap.get(e.to)
      if (!fromNode || !toNode) return null
      const x1 = fromNode.x + NODE_W
      const y1 = fromNode.y + FRAME_H / 2 + 16
      const x2 = toNode.x
      const y2 = toNode.y + FRAME_H / 2 + 16
      const dx = Math.max(40, (x2 - x1) * 0.5)
      return { ...e, d: `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}` }
    }).filter(Boolean)

    return { nodes: Array.from(nodeMap.values()), edges, worldW, worldH }
  }, [filteredGroups, rootPath])

  function fitToViewport() {
    const el = containerRef.current
    if (!el || !graph.worldW || !graph.worldH) {
      setZoom(0.92)
      setPan({ x: 20, y: 20 })
      return
    }
    const rect = el.getBoundingClientRect()
    const scaleX = (rect.width - 36) / graph.worldW
    const scaleY = (rect.height - 36) / graph.worldH
    const nextZoom = Math.max(0.45, Math.min(1.1, Number(Math.min(scaleX, scaleY).toFixed(2))))
    setZoom(nextZoom)
    setPan({ x: 18, y: 18 })
  }

  return (
    <div
      ref={containerRef}
      className={`rm-canvas-shell ${dragging ? 'is-dragging' : ''}`}
      onMouseDown={e => {
        if (e.target.closest('button')) return
        setDragging(true)
        dragOrigin.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y }
      }}
      onMouseMove={e => {
        if (!dragging) return
        setPan({ x: dragOrigin.current.panX + (e.clientX - dragOrigin.current.x), y: dragOrigin.current.panY + (e.clientY - dragOrigin.current.y) })
      }}
      onMouseUp={() => setDragging(false)}
      onMouseLeave={() => setDragging(false)}
    >
      <div className="rm-controls">
        <button type="button" onClick={() => setZoom(z => Math.min(1.5, Number((z + 0.12).toFixed(2))))} aria-label="Phóng to">+</button>
        <div className="rm-zoom-readout">{Math.round(zoom * 100)}%</div>
        <button type="button" onClick={() => setZoom(z => Math.max(0.45, Number((z - 0.12).toFixed(2))))} aria-label="Thu nhỏ">-</button>
        <button type="button" onClick={fitToViewport} aria-label="Căn vừa khung">Fit</button>
      </div>

      <div className="rm-world" style={{ width: graph.worldW, height: graph.worldH, transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}>
        <svg className="rm-svg-layer" width={graph.worldW} height={graph.worldH}>
          {graph.edges.map((edge, idx) => (
            <path
              key={idx}
              d={edge.d}
              className={`rm-edge ${edge.hasFail ? 'is-fail' : ''} ${selectedPath && (edge.from === selectedPath || edge.to === selectedPath) ? 'is-hi' : ''}`}
            />
          ))}
        </svg>

        {graph.nodes.map(node => {
          const isSel = selectedPath === node.path
          return (
            <div key={node.path} className="rm-node-wrap" style={{ left: node.x, top: node.y, width: NODE_W }}>
              <div className="rm-node-path">
                {node.depth === 0 && <span className="rm-start-pill">ROOT</span>}
                <span>{node.path}</span>
              </div>
              <button
                type="button"
                className={`rm-frame ${node.failCount > 0 ? 'rm-has-fail' : node.passCount > 0 ? 'rm-has-pass' : ''} ${isSel ? 'rm-sel' : ''}`}
                onClick={() => {
                  setSelectedPath(node.path)
                  if (node.testList[0] && onSelectCase) onSelectCase(node.testList[0].id)
                }}
              >
                {node.screenshot ? (
                  <img src={node.screenshot} alt={node.path} className="rm-thumb-img" />
                ) : (
                  <div className="rm-mini-dom-card">
                    <strong>{node.title || node.path}</strong>
                    <small>HTTP {node.httpStatus}</small>
                  </div>
                )}
              </button>
              <div className="rm-node-meta">
                {node.failCount > 0 && <span className="rm-fail-text">{node.failCount} lỗi · </span>}
                <span>{node.testList.length} case</span>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
