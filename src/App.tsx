import { lazy, Suspense, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import {
  Box,
  Upload,
  CircleUserRound, FolderOpen, Share, Plus, FileBox, Package, History as HistoryIcon,
  X,
  Check,
  ChevronDown,
  Circle,
  Focus, Eye, EyeOff, Move,
  Grid2X2,
  Layers,
  MessageCircle, PanelRightOpen,
} from 'lucide-react'
import type { CameraView, GeometrySelection, ModelAppearance, PinnedDimension, PreviewFace, SelectionMode, ViewportContext } from './ThreeViewport'
import type { PreviewQuality } from './previewMeshes'
import { SidebarDivider } from './SidebarDivider'
import { Account, CodexPanel } from './CodexPanel'
import { forget, restore } from './outbox'
import { ProjectList, type Library } from './ProjectList'
import { VersionsPanel } from './VersionsPanel'
import { useCodex } from './useCodex'
import { useExportFile } from './exportFile'
import './App.css'

interface FeatureInfo {
  id: string
  name: string
  color: string
  kind: string
  volume: number | null
  bounds: { min: number[]; max: number[]; size: number[] }
  solidCount: number
  faceCount: number
  mesh: string
}

interface ModelManifest {
  compactPreview?: boolean
  meshOnly?: boolean
  modelId: string
  sourcePath: string
  name: string
  units: string
  revision: string
  generatedAt: string
  valid: boolean
  bounds: { min: number[]; max: number[]; size: number[] }
  volume: number | null
  solidCount: number
  faceCount: number
  faces: PreviewFace[]
  features: FeatureInfo[]
  partsArchive?: string
}

interface ModelCatalogEntry {
  id: string
  name: string
  sourcePath: string
  manifest: string | null
  revision: string | null
  rendered: boolean
}

interface ModelCatalog {
  library?: Library
  activeModelId: string
  models: ModelCatalogEntry[]
}

interface ContextMenuState extends ViewportContext {
  left: number
  top: number
}

const ThreeViewport = lazy(() => import('./ThreeViewport').then(module => ({ default: module.ThreeViewport })))
const Terminal = lazy(() => import('./TerminalPanel').then(module => ({ default: module.TerminalPanel })))

const defaultAppearance: ModelAppearance = { bodies: {}, faces: {} }
const colorSwatches = ['#779393', '#ddb16d', '#e8e8e1', '#464d52', '#d46b63', '#dd924e', '#e8c75e', '#85b77b', '#5da995', '#69a7cc', '#7f88cf', '#b383bc']

function uniqueSelections(items: GeometrySelection[]) {
  return items.filter((item, index) => items.findIndex((candidate) => candidate.featureId === item.featureId && candidate.faceId === item.faceId) === index)
}

const draftPrefix = 'form-cad-draft:'
const wideLayout = window.matchMedia('(min-width: 760px) and (min-aspect-ratio: 2/3)')

function App() {
  const [terminal, setTerminal] = useState(false)
  const [library, setLibrary] = useState<Library>({ version: 0, projects: {} })
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null)
  const [selectedModelId, setSelectedModelId] = useState<string | null>(() => {
    try { return sessionStorage.getItem('form-cad-project') || localStorage.getItem('form-cad-last-project') } catch { return null }
  })
  // Store each draft separately so simultaneous tabs cannot replace each other's lists.
  const [newProjects, setNewProjects] = useState<Record<string, string>>(() => {
    const drafts: Record<string, string> = {}
    try {
      Object.assign(drafts, JSON.parse(sessionStorage.getItem('form-cad-drafts') || '{}'))
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith(draftPrefix)) drafts[key.slice(draftPrefix.length)] = localStorage.getItem(key) || 'New model'
      }
    } catch { /* Storage is optional. */ }
    return drafts
  })
  function rememberDraft(id: string, title: string) {
    setNewProjects(current => ({ ...current, [id]: title }))
    try { localStorage.setItem(draftPrefix + id, title) } catch { /* Keep it in memory. */ }
  }
  useEffect(() => {
    try {
      if (selectedModelId) sessionStorage.setItem('form-cad-project', selectedModelId)
      else sessionStorage.removeItem('form-cad-project')
    } catch { /* Keep working in memory if storage is unavailable. */ }
  }, [selectedModelId])
  useEffect(() => {
    const syncDraft = (event: StorageEvent) => {
      if (!event.key?.startsWith(draftPrefix) || !event.newValue) return
      const id = event.key.slice(draftPrefix.length)
      const title = event.newValue
      setNewProjects(current => ({ ...current, [id]: title }))
    }
    window.addEventListener('storage', syncDraft)
    return () => window.removeEventListener('storage', syncDraft)
  }, [])
  const [sheet, setSheet] = useState<'library' | 'account' | 'share' | 'parts' | 'versions' | null>(null)
  const [wide, setWide] = useState(wideLayout.matches)
  const [sidebar, setSidebar] = useState(() => {
    try { return localStorage.getItem('form-cad-sidebar') !== 'hidden' } catch { return true }
  })
  const [phoneChat, setPhoneChat] = useState(false)
  const [skillsOpen, setSkillsOpen] = useState(false)
  const expanded = wide ? sidebar : phoneChat
  function setExpanded(open: boolean) {
    if (!open) setSkillsOpen(false)
    if (!wide) return setPhoneChat(open)
    setSidebar(open)
    try { localStorage.setItem('form-cad-sidebar', open ? 'visible' : 'hidden') } catch { /* Session only. */ }
  }
  useEffect(() => {
    const resize = () => setWide(wideLayout.matches)
    wideLayout.addEventListener('change', resize)
    return () => wideLayout.removeEventListener('change', resize)
  }, [])
  const dialog = useRef<HTMLDialogElement>(null)
  const catalogPreview = catalog?.models.find(model => model.id === selectedModelId && model.rendered && !library.projects[model.id]?.trash)
  const customName = selectedModelId ? library.projects[selectedModelId]?.name : undefined
  const projectTitle = customName ?? (selectedModelId ? newProjects[selectedModelId] : undefined)
  const [manifest, setManifest] = useState<ModelManifest | null>(null)
  const [detail, setDetail] = useState<ModelManifest | null>(null)
  const [failedFaceRevision, setFailedFaceRevision] = useState<string | null>(null)
  const [faceAttempt, retryFaces] = useState(0)
  const projectManifest = manifest?.modelId === selectedModelId ? manifest : null
  const exactFaces = detail?.modelId === selectedModelId && detail.revision === projectManifest?.revision ? detail.faces : undefined
  const currentManifest = useMemo(() => projectManifest && exactFaces
    ? { ...projectManifest, faces: exactFaces } : projectManifest, [projectManifest, exactFaces])
  const creating = !!projectTitle && !catalogPreview && !currentManifest
  const pendingDraft = creating && catalog !== null
  const connection = useCodex(selectedModelId || 'workspace', sheet === 'library')
  // Codex names a new draft during its first reply. Keep that name with the local draft.
  const generatedTitle = creating && !customName && connection.chat?.model === selectedModelId ? connection.chat?.title : undefined
  if (selectedModelId && generatedTitle && newProjects[selectedModelId] !== generatedTitle) {
    setNewProjects(current => ({ ...current, [selectedModelId]: generatedTitle }))
  }
  useEffect(() => {
    if (!selectedModelId || !generatedTitle) return
    try { localStorage.setItem(draftPrefix + selectedModelId, generatedTitle) } catch { /* Keep it in memory. */ }
  }, [selectedModelId, generatedTitle])
  useEffect(() => {
    if (sheet && !dialog.current?.open) dialog.current?.showModal()
    if (!sheet) dialog.current?.close()
  }, [sheet])
  const [cameraMenuOpen, setCameraMenuOpen] = useState(false)
  const [manifestError, setManifestError] = useState<string | null>(null)
  const [previewQuality, setPreviewQuality] = useState<PreviewQuality>(() => {
    try {
      const saved = localStorage.getItem('form-cad-preview-quality')
      if (saved === 'light' || saved === 'balanced') return saved
    } catch { /* Storage is optional. */ }
    return 'full'
  })
  const [previewAttempt, retryPreview] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [selectedFaceId, setSelectedFaceId] = useState<string | null>(null)
  const [selectedItems, setSelectedItems] = useState<GeometrySelection[]>([])
  const [selectionMode, setSelectionMode] = useState<SelectionMode>('body')
  const [fitRequest, setFitRequest] = useState(0)
  const [cameraView, setCameraView] = useState<CameraView>('iso')
  const [showGrid, setShowGrid] = useState(false)
  const [attachments, setAttachments] = useState<Record<string, string[]>>({})
  const photos = attachments[selectedModelId || ''] || []
  const setPhotos = (next: string[]) => {
    if (!selectedModelId) return
    setAttachments(current => ({ ...current, [selectedModelId]: next }))
  }
  const selectionVersion = useRef(0)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const agentRequest = drafts[selectedModelId || ''] || ''
  const setAgentRequest = (value: string) => {
    setDrafts(current => ({ ...current, [selectedModelId || '']: value }))
  }
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [hiddenByModel, setHiddenByModel] = useState<Record<string, string[]>>({})
  const [allPins, setPinnedDimensions] = useState<PinnedDimension[]>([])
  const [savedAppearance, setSavedAppearance] = useState<{ modelId: string; colors: ModelAppearance } | null>(null)
  const [customColor, setCustomColor] = useState('#779393')
  const [savingColor, setSavingColor] = useState(false)
  const [notice, setNotice] = useState('')

  const [connected, setConnected] = useState<boolean | null>(null)
  const [importing, setImporting] = useState(false)
  const [importError, setImportError] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)

  async function importFile(file: File) {
    setImportError('')
    if (!/\.(stp|step|stl)$/i.test(file.name) || !file.size || file.size > 32 * 1024 * 1024) {
      setImportError('Choose a non-empty STEP, STP or STL file up to 32 MB.')
      return
    }
    const startVersion = selectionVersion.current
    setImporting(true)
    setSheet(null)
    try {
      const result = await fetch('/api/import?name=' + encodeURIComponent(file.name), {
        method: 'POST', body: file, signal: AbortSignal.timeout(150000),
      })
      const data = await result.json()
      if (!result.ok || !data.id) throw new Error(data.error || 'Import failed.')
      if (selectionVersion.current === startVersion) selectModel(data.id)
      setNotice('Imported ' + file.name)
    } catch (error) {
      setImportError(error instanceof Error ? error.message : 'Import failed. Try again.')
    } finally {
      setImporting(false)
    }
  }

  const cameraMenuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return

    const root = document.documentElement
    const updateKeyboardInset = () => {
      // Page zoom on a folded display can make 16 CSS pixels smaller than
      // 16 screen points. Size the field before focus so WebKit needn't zoom.
      const editing = document.activeElement?.matches('textarea, input, [contenteditable=true]')
      if (!editing) {
        // iOS reports the portrait screen size in landscape too. Compare like with like.
        const { width = 0, height = 0 } = window.screen
        const screenWidth = (window.innerWidth > window.innerHeight ? Math.max(width, height) : Math.min(width, height)) || window.innerWidth
        const ratio = Math.max(1, window.innerWidth / screenWidth, 1 / (viewport.scale || 1))
        root.style.setProperty('--typing-size', Math.ceil(17 * Math.min(2, ratio)) + 'px')
      }
      const keyboard = editing && viewport.height > 0 && window.innerHeight - viewport.height > 60
      const top = keyboard ? Math.max(0, viewport.offsetTop) : 0
      const bottom = keyboard ? Math.max(0, window.innerHeight - viewport.height - top) : 0
      root.style.setProperty('--keyboard-top', Math.round(top) + 'px')
      root.style.setProperty('--keyboard-inset', Math.ceil(bottom) + 'px')
    }
    updateKeyboardInset()
    viewport.addEventListener('resize', updateKeyboardInset)
    viewport.addEventListener('scroll', updateKeyboardInset)
    window.addEventListener('resize', updateKeyboardInset)
    document.addEventListener('focusin', updateKeyboardInset)
    document.addEventListener('focusout', updateKeyboardInset)
    return () => {
      viewport.removeEventListener('resize', updateKeyboardInset)
      viewport.removeEventListener('scroll', updateKeyboardInset)
      window.removeEventListener('resize', updateKeyboardInset)
      document.removeEventListener('focusin', updateKeyboardInset)
      document.removeEventListener('focusout', updateKeyboardInset)
      for (const key of ['--typing-size', '--keyboard-inset', '--keyboard-top']) root.style.removeProperty(key)
    }
  }, [])

  useEffect(() => {
    if (!cameraMenuOpen && !contextMenu && selectionMode !== 'move') return
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node
      if (cameraMenuOpen && !cameraMenuRef.current?.contains(target)) setCameraMenuOpen(false)
      if (contextMenu && !(target instanceof Element && target.closest('.selection-context-menu'))) setContextMenu(null)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (selectionMode === 'move' && !cameraMenuOpen && !contextMenu) setSelectionMode('body')
        setCameraMenuOpen(false)
        setContextMenu(null)
      }
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [cameraMenuOpen, contextMenu, selectionMode])

  const syncLibrary = useEffectEvent((next: ModelCatalog) => {
    if (next.library) updateLibrary(next.library, next)
  })

  useEffect(() => {
    let active = true
    let latestCatalog = ''
    let pending = false
    const refreshCatalog = async () => {
      if (pending || document.hidden) return
      pending = true
      try {
        const response = await fetch(`/generated/catalog.json?poll=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(10000) })
        if (!response.ok) throw new Error('Catalog unavailable')
        const next = await response.json() as ModelCatalog
        if (active) setConnected(true)
        const signature = `${next.library?.version}:${next.activeModelId}:${next.models.map((model) => `${model.id}=${model.revision ?? 'source'}`).join(',')}`
        if (!active || signature === latestCatalog) return
        latestCatalog = signature
        setCatalog(next)
        syncLibrary(next)
        // A catalog update can add projects, but never changes the open one.
        setSelectedModelId(current => {
          if (current) return current
          const rendered = next.models.filter(model => model.rendered && !next.library?.projects[model.id]?.trash)
          return rendered.find(model => model.id === next.activeModelId)?.id ?? rendered[0]?.id ?? null
        })
      } catch {
        if (active) setConnected(false)
      } finally {
        pending = false
      }
    }
    document.addEventListener('visibilitychange', refreshCatalog)
    void refreshCatalog()
    const interval = window.setInterval(() => void refreshCatalog(), 1600)
    return () => {
      document.removeEventListener('visibilitychange', refreshCatalog)
      active = false
      window.clearInterval(interval)
    }
  }, [])

  const catalogRevision = useEffectEvent((id: string) => catalog?.models.find((model) => model.id === id)?.revision)

  useEffect(() => {
    if (!selectedModelId || pendingDraft) return
    const download = new AbortController()
    let latestRevision = ''
    let fetching = false
    const refreshModel = async () => {
      if (document.hidden || fetching || (latestRevision && latestRevision === catalogRevision(selectedModelId))) return
      fetching = true
      try {
        const response = await fetch(`/generated/models/${encodeURIComponent(selectedModelId)}/manifest.json?view=auto`, {
          cache: 'no-cache', signal: download.signal,
        })
        if (!response.ok) throw new Error('Preview unavailable')
        const next = await response.json() as ModelManifest
        if (download.signal.aborted || next.revision === latestRevision) return
        const regenerated = latestRevision !== ''
        setManifestError(null)
        latestRevision = next.revision
        if (!regenerated) {
          setContextMenu(null)
          setSelectionMode('body')
        }
        setManifest(next)
        try {
          const saved = JSON.parse(localStorage.getItem(`cad-dimensions:${next.modelId}:${next.revision}`) ?? '[]') as PinnedDimension[]
          setPinnedDimensions(Array.isArray(saved) ? saved.filter((pin) => typeof pin.faceId === 'string' && typeof pin.edgeId === 'string' && typeof pin.targetLength === 'string') : [])
        } catch { setPinnedDimensions([]) }
        setSelectedId((current) => regenerated && next.features.some((feature) => feature.id === current)
          ? current
          : null)
        setSelectedFaceId((current) => regenerated && next.faces.some((face) => face.id === current) ? current : null)
        setSelectedItems((current) => {
          const kept = regenerated ? current.filter((item) => next.features.some((feature) => feature.id === item.featureId)
            && (!item.faceId || next.faces.some((face) => face.id === item.faceId))) : []
          return kept
        })
        if (regenerated) setNotice('Model updated')
      } catch {
        if (!download.signal.aborted) setManifestError(selectedModelId)
      } finally {
        fetching = false
      }
    }
    document.addEventListener('visibilitychange', refreshModel)
    void refreshModel()
    const interval = window.setInterval(() => void refreshModel(), 1600)
    return () => {
      document.removeEventListener('visibilitychange', refreshModel)
      download.abort()
      window.clearInterval(interval)
    }
  }, [selectedModelId, pendingDraft, previewAttempt])

  useEffect(() => {
    if (!notice) return
    const timeout = window.setTimeout(() => setNotice(''), 2400)
    return () => window.clearTimeout(timeout)
  }, [notice])

  const viewportReady = !!currentManifest
  const canAdjustPreview = !!(currentManifest?.compactPreview || catalog?.library)
  const previewFailed = manifestError === selectedModelId && !!selectedModelId
  const appearance = savedAppearance?.modelId === selectedModelId ? savedAppearance.colors : defaultAppearance
  const needsFaces = selectionMode === 'face' || allPins.length > 0 || Object.keys(appearance.faces).length > 0
  const detailsRevision = needsFaces && projectManifest?.compactPreview && !exactFaces
    ? projectManifest.revision : null
  useEffect(() => {
    if (!detailsRevision || !selectedModelId) return
    const controller = new AbortController()
    const model = encodeURIComponent(selectedModelId)
    async function fetchFaces() {
      try {
        const response = await fetch(`/generated/models/${model}/manifest.json`, {
          cache: 'no-cache', signal: controller.signal,
        })
        if (!response.ok) throw new Error('Could not load exact face metadata')
        const next = await response.json() as ModelManifest
        if (controller.signal.aborted) return
        if (next.revision !== detailsRevision) throw new Error('Model revision changed')
        setFailedFaceRevision(null)
        setDetail(next)
      } catch {
        if (!controller.signal.aborted) setFailedFaceRevision(detailsRevision)
      }
    }
    void fetchFaces()
    return () => controller.abort()
  }, [selectedModelId, detailsRevision, faceAttempt])
  function retryFaceDetails() {
    setFailedFaceRevision(null)
    retryFaces(attempt => attempt + 1)
  }

  const hiddenBodies = useMemo(() => {
    const hidden = new Set(currentManifest ? hiddenByModel[currentManifest.modelId] : [])
    return new Set(currentManifest?.features.filter(part => hidden.has(part.id)).map(part => part.id))
  }, [currentManifest, hiddenByModel])
  const pinnedDimensions = useMemo(() => {
    if (!hiddenBodies.size) return allPins
    const hiddenFaces = new Set(currentManifest?.faces.filter(face => hiddenBodies.has(face.featureId)).map(face => face.id))
    return allPins.filter(pin => !hiddenFaces.has(pin.faceId))
  }, [allPins, currentManifest, hiddenBodies])
  function deleted(id: string) {
    const entry = library.projects[id]
    return !!(entry?.trash || entry?.removed)
  }
  const availableModels = catalog?.models.filter(model => model.rendered && !deleted(model.id)) ?? []
  const runningModels = connection.chat?.runningModels ?? []
  const savedDrafts = new Map(connection.chat?.savedDrafts?.map(draft => [draft.id, draft]))
  const pendingProjects = [...new Set([...savedDrafts.keys(), ...Object.keys(newProjects), ...Object.keys(library.projects), ...runningModels])]
    .filter(id => !deleted(id) && !availableModels.some(model => model.id === id))
  const selectedFeature = currentManifest?.features.find((feature) => feature.id === selectedId) ?? null
  const selectedFace = currentManifest?.faces.find((face) => face.id === selectedFaceId) ?? null
  const selectedContext = contextMenu
    ? { featureId: contextMenu.featureId, faceId: contextMenu.faceId, selections: contextMenu.selections }
    : { featureId: selectedId, faceId: selectedFaceId, selections: selectedItems }

  useEffect(() => {
    if (!selectedModelId || creating) return
    let active = true
    void fetch(`/api/models/${selectedModelId}/appearance`, { cache: 'no-store' }).then(async (response) => {
      if (!response.ok) return
      const colors = await response.json() as ModelAppearance
      if (active) setSavedAppearance({ modelId: selectedModelId, colors })
    }).catch(() => {})
    return () => { active = false }
  }, [selectedModelId, creating, projectManifest?.revision])

  const saveColor = async (color: string | null) => {
    if (!contextMenu || !selectedModelId) return
    setSavingColor(true)
    try {
      const selections = contextMenu.selections.length ? contextMenu.selections : [{ featureId: contextMenu.featureId, faceId: contextMenu.faceId }]
      const ordered = [...selections.filter((item) => !item.faceId), ...selections.filter((item) => item.faceId)]
      let colors = appearance
      for (const item of ordered) {
        const response = await fetch(`/api/models/${selectedModelId}/appearance`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind: item.faceId ? 'face' : 'body', id: item.faceId ?? item.featureId, color }),
        })
        if (!response.ok) throw new Error('Color save failed')
        colors = await response.json() as ModelAppearance
      }
      setSavedAppearance({ modelId: selectedModelId, colors })
      setContextMenu(null)
      setNotice(color ? 'Color saved' : 'Default color restored')
    } catch { setNotice('Could not save color') }
    finally { setSavingColor(false) }
  }

  const dimensionStorageKey = currentManifest ? `cad-dimensions:${currentManifest.modelId}:${currentManifest.revision}` : null

  const saveDimensions = (next: PinnedDimension[]) => {
    selectionVersion.current++
    // A hidden pin stays saved, but is excluded from the viewer and the chat.
    const pins = [...allPins.filter(pin => !pinnedDimensions.includes(pin)), ...next]
    setPinnedDimensions(pins)
    if (dimensionStorageKey) localStorage.setItem(dimensionStorageKey, JSON.stringify(pins))
  }
  const toggleDimension = (faceId: string, edgeId: string) => {
    const exists = pinnedDimensions.some((pin) => pin.faceId === faceId && pin.edgeId === edgeId)
    saveDimensions(exists ? pinnedDimensions.filter((pin) => pin.faceId !== faceId || pin.edgeId !== edgeId) : [...pinnedDimensions, { faceId, edgeId, targetLength: '' }])
  }

  function setSelection(items: GeometrySelection[]) {
    selectionVersion.current++
    setSelectedItems(items)
    setSelectedId(items.at(-1)?.featureId ?? null)
    setSelectedFaceId(items.at(-1)?.faceId ?? null)
    setContextMenu(null)
  }

  function selectViewport(featureId: string | null, faceId: string | null) {
    setSelection(featureId ? [{ featureId, faceId }] : [])
  }

  function toggleViewportSelection(featureId: string | null, faceId: string | null) {
    if (!featureId) return
    const matches = (item: GeometrySelection) => item.featureId === featureId && item.faceId === faceId
    setSelection(selectedItems.some(matches)
      ? selectedItems.filter(item => !matches(item))
      : [...selectedItems, { featureId, faceId }])
  }

  function updateLibrary(updated: Library, source = catalog) {
    if (updated.version <= library.version) return
    setLibrary(updated)
    for (const [id, project] of Object.entries(updated.projects)) {
      if (!project.removed || library.projects[id]?.removed) continue
      try {
        localStorage.removeItem(draftPrefix + id)
        for (const key of Object.keys(localStorage)) {
          if (key.startsWith(`cad-dimensions:${id}:`)) localStorage.removeItem(key)
        }
      } catch { /* Storage is optional. */ }
      void restore(id).then(items => items.forEach(forget))
    }
    if (!selectedModelId) return
    const entry = updated.projects[selectedModelId]
    if (!entry?.trash && !entry?.removed) return
    const next = source?.models.find(model => model.rendered && !updated.projects[model.id]?.trash && !updated.projects[model.id]?.removed)?.id ?? null
    try {
      if (localStorage.getItem('form-cad-last-project') === selectedModelId) {
        if (next) localStorage.setItem('form-cad-last-project', next)
        else localStorage.removeItem('form-cad-last-project')
      }
    } catch { /* Storage is optional. */ }
    setManifest(null)
    setSelectedModelId(next)
    setPhoneChat(false)
    setSkillsOpen(false)
    setPinnedDimensions([])
    selectViewport(null, null)
    setSelectionMode('body')
  }

  function changeVisibility(hidden: Set<string>, fit = false) {
    if (!currentManifest) return
    selectionVersion.current++
    setContextMenu(null)
    setHiddenByModel(current => ({ ...current, [currentManifest.modelId]: [...hidden] }))
    const kept = selectedItems.filter(item => !hidden.has(item.featureId))
    setSelectedItems(kept)
    if (selectedId && hidden.has(selectedId)) {
      setSelectedId(kept.at(-1)?.featureId ?? null)
      setSelectedFaceId(kept.at(-1)?.faceId ?? null)
    }
    if (fit) setFitRequest(value => value + 1)
  }

  function toggleBody(id: string) {
    const next = new Set(hiddenBodies)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    changeVisibility(next)
  }

  const openContextMenu = (selection: ViewportContext, additive = false) => {
    const face = currentManifest?.faces.find((item) => item.id === selection.faceId)
    const feature = currentManifest?.features.find((item) => item.id === selection.featureId)
    setCustomColor((selection.faceId ? appearance.faces[selection.faceId] : undefined) ?? appearance.bodies[selection.featureId] ?? face?.color ?? feature?.color ?? '#779393')
    selectionVersion.current++
    setSelectedId(selection.featureId)
    setSelectedFaceId(selection.faceId)
    const selections = additive
      ? uniqueSelections([...selectedItems, { featureId: selection.featureId, faceId: selection.faceId }])
      : selectedItems.some((item) => item.featureId === selection.featureId && item.faceId === selection.faceId)
        ? selectedItems
        : [{ featureId: selection.featureId, faceId: selection.faceId }]
    setSelectedItems(selections)
    setContextMenu({
      ...selection,
      selections,
      left: Math.max(8, Math.min(selection.x, window.innerWidth - 238)),
      top: Math.max(8, Math.min(selection.y, window.innerHeight - 444)),
    })
  }

  const makeTaskBrief = (featureId: string | null, faceId: string | null, selections: GeometrySelection[]) => {
    if (!currentManifest) return ''
    const feature = currentManifest.features.find((item) => item.id === featureId)
    const face = currentManifest.faces.find((item) => item.id === faceId)
    const selectionLines = selections.length > 1
      ? [`Selected geometry (${selections.length}):`, ...selections.map((item) => {
        const itemFeature = currentManifest.features.find((entry) => entry.id === item.featureId)
        const itemFace = currentManifest.faces.find((entry) => entry.id === item.faceId)
        return itemFace
          ? `- Face ${itemFace.index} (${itemFace.surfaceType}, ${itemFace.area.toFixed(2)} mm²) on ${itemFeature?.name ?? 'unknown body'}; face id ${itemFace.id}.`
          : `- Body/feature ${itemFeature?.name ?? item.featureId}; feature id ${item.featureId}.`
      })]
      : [face
        ? `Selected BREP face: ${face.name} (${face.surfaceType}, ${face.area.toFixed(2)} mm²) on ${feature?.name ?? 'unknown body'}; face id ${face.id}.`
        : feature
          ? `Selected body/feature: ${feature.name}; feature id ${feature.id}.`
          : 'Selection: the whole model.']
    return [
      `The current CAD model is ${JSON.stringify(customName || currentManifest.name)}.`,
      `Source file: ${currentManifest.sourcePath}. Model id: ${currentManifest.modelId}.`,
      ...selectionLines,
      ...pinnedDimensions.flatMap((pin) => {
        const pinnedFace = currentManifest.faces.find((item) => item.id === pin.faceId)
        const edge = pinnedFace?.edges?.find((item) => item.id === pin.edgeId)
        if (!edge) return []
        return [`Pinned edge: ${pin.edgeId} on ${pin.faceId}; ${edge.curveType} length ${edge.length.toFixed(3)} mm; endpoints ${JSON.stringify([edge.points[0], edge.points[edge.points.length - 1]])}.${pin.targetLength ? ` Requested length: ${pin.targetLength} mm.` : ''}`]
      }),
      '',
      'For requested edits only, follow these instructions.',
      currentManifest.meshOnly
        ? `Preserve ${currentManifest.sourcePath} as an STL reference in mm. Rebuild the requested geometry in models/${currentManifest.modelId}.py with build123d. Then run:`
        : `Edit only ${currentManifest.sourcePath} and preserve unrelated geometry. Then run:`,
      `uv run --offline --no-sync cad validate ${currentManifest.modelId}`,
      `uv run --offline --no-sync cad render ${currentManifest.modelId}`,
    ].join('\n')
  }

  function selectModel(id: string) {
    if (selectedModelId !== id) {
      setDetail(null)
      setFailedFaceRevision(null)
      setManifestError(null)
      setCameraView('iso')
      setPhoneChat(false)
      setNotice('')
      setPinnedDimensions([])
      setSkillsOpen(false)
      selectViewport(null, null)
      setSelectionMode('body')
    }
    try { localStorage.setItem('form-cad-last-project', id) } catch { /* Tab storage still works. */ }
    setSelectedModelId(id)
    setSheet(null)
  }

  function openConversation() {
    setSkillsOpen(false)
    setContextMenu(null)
    setExpanded(true)
  }

  async function submit() {
    openConversation()
    const context = creating
      ? `${customName ? `Project name: ${JSON.stringify(customName)}. ` : ''}Create models/${selectedModelId}.py with a descriptive CADModel name. Validate and render ${selectedModelId}.`
      : makeTaskBrief(selectedContext.featureId, selectedContext.faceId, selectedContext.selections)
    const version = selectionVersion.current
    const labels = selectedContext.selections.map(item => {
      const body = currentManifest?.features.find(feature => feature.id === item.featureId)
      const face = currentManifest?.faces.find(face => face.id === item.faceId)
      return [body?.name || item.featureId, face?.name].filter(Boolean).join(' · ')
    })
    for (const pin of pinnedDimensions) {
      const face = currentManifest?.faces.find(item => item.id === pin.faceId)
      const edge = face?.edges?.find(item => item.id === pin.edgeId)
      if (edge) labels.push(`${face?.name} · Edge ${edge.index} · ${Number(edge.length.toFixed(2))} mm${pin.targetLength ? ' → ' + pin.targetLength + ' mm' : ''}`)
    }
    const sent = await connection.act('send', { text: agentRequest, context, selection: labels, photos })
    if (sent && selectedModelId) {
      if (version === selectionVersion.current) {
        selectViewport(null, null)
        if (pinnedDimensions.length) saveDimensions([])
      }
      if (photos.length) setAttachments(current => current[selectedModelId] === photos ? { ...current, [selectedModelId]: [] } : current)
      setDrafts(current => current[selectedModelId] === agentRequest ? { ...current, [selectedModelId]: '' } : current)
    }
  }

  const modelName = customName || (creating ? projectTitle : currentManifest?.name || availableModels.find(model => model.id === selectedModelId)?.name)
  const exportName = customName?.replace(/[^\p{L}\p{N} _.-]+/gu, '-').slice(0, 60).trim() || selectedModelId
  const selection = selectedItems.length > 1 ? `${selectedItems.length} selected`
    : selectedFace ? `${selectedFeature?.name} · ${selectedFace.name}` : selectedFeature?.name || ''
  const size = selectedFace?.bounds.size || selectedFeature?.bounds.size || currentManifest?.bounds.size

  const resetView = () => {
    setCameraView('iso')
    setFitRequest(value => value + 1)
  }

  return (
    <main className={`studio app-viewport${expanded ? wide ? ' with-sidebar' : ' with-phone-chat' : ''}`}>
      <header className="studio-bar">
        <button className="icon-btn library-button" aria-label="Models and imports" onClick={() => setSheet('library')}><FolderOpen /><span>Models</span></button>
        <button className="model-title" aria-label={`Switch CAD model, ${modelName || 'Models'}`} onClick={() => setSheet('library')}>
          <span>{modelName || 'Models'}</span><ChevronDown size={16}/>
        </button>
        <button className="icon-btn" aria-label="Version history" title="Version history"
          disabled={!currentManifest || currentManifest.meshOnly} onClick={() => setSheet('versions')}><HistoryIcon /></button>
        <button className="icon-btn" aria-label="Share model" disabled={!currentManifest} onClick={() => setSheet('share')}><Share /></button>
        <button className={`icon-btn account-icon${connection.chat?.account ? ' signed-in' : ''}`} aria-label="Codex account" onClick={() => setSheet('account')}><CircleUserRound /></button>
        {!expanded && <button className="open-chat" onClick={() => setExpanded(true)} aria-label="Open Codex chat">
          {connection.chat?.progress ? <span className="activity-dot"/> : <PanelRightOpen size={19}/>} Codex
        </button>}
        <input ref={fileInput} hidden type="file" aria-label="Import STEP or STL" onChange={event => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void importFile(file)
        }}/>
      </header>
      <section className="viewport-panel" aria-label="Interactive CAD viewer">
          <div className="viewport-toolbar">
            <div className="mode-switch" role="group" aria-label="Selection mode">
              <button type="button" className={selectionMode === 'body' ? 'active' : ''} aria-pressed={selectionMode === 'body'} onClick={() => {
                setSelectionMode('body')
              }}><Box size={14} />Body</button>
              <button type="button" disabled={!currentManifest?.faceCount} className={selectionMode === 'face' ? 'active' : ''} aria-pressed={selectionMode === 'face'} onClick={() => setSelectionMode('face')}><Circle size={13} />Face</button>
              <button type="button" className={selectionMode === 'move' ? 'active move-toggle' : 'move-toggle'}
                disabled={!viewportReady} aria-label="Move parts" title="Move parts in preview only" aria-pressed={selectionMode === 'move'}
                onClick={() => setSelectionMode(selectionMode === 'move' ? 'body' : 'move')}><Move size={15}/><span>Move</span></button>
            </div>
            <div className="view-tools">
              <button className="tool-button" type="button" aria-label="Parts and dimensions" onClick={() => setSheet('parts')}><Layers size={18}/></button>
              <button className={`tool-button${showGrid ? ' active' : ''}`} type="button" aria-label="Toggle grid" disabled={!viewportReady} aria-pressed={showGrid} title="Toggle grid" onClick={() => setShowGrid((current) => !current)}><Grid2X2 size={15} /></button>
              <button className="tool-button" type="button" aria-label="Reset isometric view" title="Fit model" onClick={resetView}><Focus size={15} /></button>
              <div className="camera-menu" ref={cameraMenuRef}>
                <button className="camera-trigger" type="button" aria-expanded={cameraMenuOpen} onClick={() => setCameraMenuOpen((open) => !open)}>{cameraView.toUpperCase()}<ChevronDown size={13} /></button>
                {cameraMenuOpen && (
                  <div className="camera-options" role="menu" aria-label="Standard views">
                    {(['iso', 'top', 'bottom', 'front', 'back', 'left', 'right'] as CameraView[]).map((view) => (
                      <button type="button" role="menuitemradio" aria-checked={cameraView === view} className={cameraView === view ? 'selected' : ''} key={view} onClick={() => {
                        setCameraView(view)
                        setFitRequest(value => value + 1)
                        setCameraMenuOpen(false)
                      }}>{view === 'iso' ? 'Isometric' : view[0].toUpperCase() + view.slice(1)}</button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="viewport-stage">
            {importing && <div className="toast" role="status">Importing and preparing preview…</div>}
            {importError && <button className="import-error" role="alert" onClick={() => setImportError('')}>{importError}<X size={17} /></button>}
            {viewportReady ? (
              <Suspense fallback={<div className="face-preview-status" role="status">Loading 3D preview…</div>}>
                <ThreeViewport
                  key={currentManifest.modelId}
                  visible={wide || !expanded}
                  hiddenBodies={hiddenBodies}
                  features={currentManifest.features}
                  faces={currentManifest.faces}
                  revision={currentManifest.revision}
                  compactModel={currentManifest.compactPreview || (canAdjustPreview && previewQuality !== 'full') ? currentManifest.modelId : undefined}
                  previewQuality={canAdjustPreview ? previewQuality : 'full'}
                  onHideBody={toggleBody}
                  selectedFeatureId={selectedId}
                  selectedFaceId={selectedFaceId}
                  selectedItems={selectedItems}
                  selectionMode={selectionMode}
                  onFinishMove={() => setSelectionMode('body')}
                  fitRequest={fitRequest}
                  cameraView={cameraView}
                  showGrid={showGrid}
                  onSelect={toggleViewportSelection}
                  onContextMenu={openContextMenu}
                  appearance={appearance}
                  pinnedDimensions={pinnedDimensions}
                  onToggleDimension={toggleDimension}
                />
              </Suspense>
            ) : <div className="preview-empty"><Box size={46} strokeWidth={1.3}/>
              <strong>{creating ? connection.chat?.progress || (connection.chat?.messages.length ? 'Draft · No preview yet' : 'Start with an idea')
                : selectedModelId ? previewFailed ? 'Preview unavailable' : 'Opening model…' : 'Your workspace'}</strong>
              {!selectedModelId && <span>Open Models to pick a design or import a file.</span>}
              {creating && <span>{connection.chat?.messages.at(-1)?.role === 'assistant' && !connection.chat.progress
                ? 'Codex replied. Check the conversation for next steps.' : 'The first render will appear here.'}</span>}
              {previewFailed && !creating && <button className="open-chat" onClick={() => {
                setManifestError(null)
                retryPreview(attempt => attempt + 1)
              }}>Retry preview</button>}
              {creating && !expanded && <button className="open-chat" onClick={openConversation}>Open chat</button>}
            </div>}

            {currentManifest && selectionMode !== 'move' && (
              <div className="viewport-dimensions" aria-label="Model dimensions">
                <button className="measure-chip" onClick={() => setSheet('parts')}>{size?.map(n => Number(n.toFixed(1))).join(' × ')} mm</button>
                {currentManifest.faces.length > 0 && pinnedDimensions.length > 0 && (
                  <div className="pinned-dimensions" aria-label="Pinned edge dimensions">
                    <div className="bounds-label">PINNED EDGES · requested length</div>
                    {pinnedDimensions.map((pin) => {
                      const face = currentManifest.faces.find((item) => item.id === pin.faceId)
                      const edge = face?.edges?.find((item) => item.id === pin.edgeId)
                      if (!edge) return null
                      return <div className="pinned-dimension-row" key={pin.edgeId}>
                        <span title={pin.edgeId}>F{face?.index} / E{edge.index} · {edge.length.toFixed(1)}</span>
                        <input type="number" min="0.01" step="0.1" placeholder="New mm" aria-label={`Requested length for face ${face?.index} edge ${edge.index}`} value={pin.targetLength} onChange={(event) => saveDimensions(pinnedDimensions.map((item) => item.edgeId === pin.edgeId ? { ...item, targetLength: event.target.value } : item))} />
                        <button type="button" aria-label={`Remove pinned edge ${edge.index}`} onClick={() => toggleDimension(pin.faceId, pin.edgeId)}>×</button>
                      </div>
                    })}
                    <button className="pinned-send" type="button" onClick={openConversation}>Ask Codex about these dimensions</button>
                  </div>
                )}
              </div>
            )}

            {(hiddenBodies.size > 0 || selectedItems.length > 0) && <div className="viewport-reset-actions">
              {selectedItems.length > 0 && <button className="restore-bodies" onClick={() => selectViewport(null, null)}>
                <X size={15}/><strong>Clear selection</strong>
              </button>}
              {hiddenBodies.size > 0 && <button className="restore-bodies" onClick={() => changeVisibility(new Set(), true)}>
                <EyeOff size={15}/>{hiddenBodies.size} hidden <strong>Show all</strong>
              </button>}
            </div>}
            {detailsRevision && <div className="face-preview-status" role="status">
              {failedFaceRevision === detailsRevision ? <>Could not load face details. <button type="button" onClick={retryFaceDetails}>Retry</button></> : 'Loading face details…'}
            </div>}
            {currentManifest && canAdjustPreview && selectionMode === 'body' && connected !== false && (
              <label className="preview-quality">
                <span>Preview</span>
                <strong>{previewQuality === 'full' ? 'Full' : previewQuality === 'balanced' ? 'Balanced' : 'Light'}</strong>
                <ChevronDown size={14}/>
                <select aria-label="Preview quality" value={previewQuality} onChange={event => {
                  const value = event.target.value as PreviewQuality
                  setPreviewQuality(value)
                  try { localStorage.setItem('form-cad-preview-quality', value) } catch { /* Session only. */ }
                }}>
                  <option value="full">Full · all triangles</option>
                  <option value="balanced">Balanced · smaller preview</option>
                  <option value="light">Light · lowest data</option>
                </select>
              </label>
            )}
            {connected === false && <span className="preview-offline" role="status">Preview offline</span>}
            {notice && !importing && <div className="toast" role="status"><Check size={14} />{notice}</div>}
            {contextMenu && (
              <div className="selection-context-menu" role="menu" aria-label="Selected geometry actions" style={{ left: contextMenu.left, top: contextMenu.top }}>
                <div className="context-heading">{contextMenu.selections.length > 1 ? `${contextMenu.selections.length} SELECTED ITEMS` : contextMenu.faceId ? 'SELECTED FACE' : 'SELECTED BODY'}</div>
                <button type="button" role="menuitem" onClick={() => {
                  setContextMenu(null)
                  setSelectionMode('move')
                }}><Move size={16}/>Move in preview</button>
                <button type="button" role="menuitem" onClick={() => toggleBody(contextMenu.featureId)}><EyeOff size={16}/>Hide body</button>
                {currentManifest && currentManifest.features.length > 1 && <button type="button" role="menuitem" onClick={() => {
                  changeVisibility(new Set(currentManifest.features.map(part => part.id).filter(id => id !== contextMenu.featureId)), true)
                }}><Focus size={16}/>Isolate body</button>}
                <div className="context-colors" role="group" aria-label={contextMenu.faceId ? 'Face color' : 'Body color'}>
                  <div className="context-color-label">COLOR</div>
                  <div className="color-swatches">
                    {colorSwatches.map((color) => <button key={color} type="button" className="color-swatch" aria-label={`Set color ${color}`} title={color} disabled={savingColor} style={{ background: color }} onClick={() => void saveColor(color)} />)}
                  </div>
                  <form className="custom-color" onSubmit={(event) => { event.preventDefault(); if (/^#[0-9a-f]{6}$/i.test(customColor)) void saveColor(customColor) }}>
                    <input type="text" aria-label="Custom hex color" spellCheck={false} maxLength={7} pattern="#[0-9a-fA-F]{6}" value={customColor} onChange={(event) => setCustomColor(event.target.value)} />
                    <button type="submit" disabled={savingColor || !/^#[0-9a-f]{6}$/i.test(customColor)}>Apply</button>
                  </form>
                  <button className="reset-color" type="button" disabled={savingColor} onClick={() => void saveColor(null)}>Reset color</button>
                </div>
                <button type="button" role="menuitem" onClick={openConversation}><MessageCircle size={16} />Ask Codex</button>
              </div>
            )}
          </div>

      </section>
      {wide && expanded && <SidebarDivider />}
      {expanded && <CodexPanel key={selectedModelId} connection={connection} close={() => setExpanded(false)}
      skillsOpen={skillsOpen} setSkillsOpen={setSkillsOpen}
      photos={photos} setPhotos={setPhotos} modelName={modelName || 'Models'} signIn={() => setSheet('account')} draft={agentRequest}
      setDraft={setAgentRequest}
      submit={submit} selection={selection} clear={() => selectViewport(null, null)}
      pendingPins={detailsRevision && allPins.length ? { retry: failedFaceRevision === detailsRevision ? retryFaceDetails : undefined } : undefined}
      creating={creating} ready={creating || !!currentManifest} />}
      {terminal && <Suspense fallback={null}><Terminal open onClose={() => setTerminal(false)}/></Suspense>}
      <dialog ref={dialog} className="sheet" aria-labelledby="sheet-title" onCancel={() => setSheet(null)}
        onClick={event => { if (event.target === event.currentTarget) setSheet(null) }}>
        <div className="sheet-content">
          <div className="sheet-head"><h2 id="sheet-title">{sheet === 'library' ? 'Models' : sheet === 'parts' ? 'Parts & dimensions' : sheet === 'account' ? 'Codex' : sheet === 'versions' ? 'Versions' : 'Share model'}</h2>
            <button className="icon-btn" aria-label="Close" onClick={() => setSheet(null)}><X size={20}/></button>
          </div>
          {sheet === 'account' && <Account connection={connection}/>}
          {sheet === 'library' && <>
            <div className="library-actions">
              <button className="primary" onClick={() => {
                const id = 'design-' + crypto.getRandomValues(new Uint32Array(1))[0].toString(36)
                rememberDraft(id, 'New model ' + (Object.keys(newProjects).length + 1))
                selectModel(id)
                setExpanded(true)
              }}><Plus size={19}/>New model</button>
              <button className="secondary" disabled={importing} onClick={() => fileInput.current?.click()}><Upload size={19}/>Import</button>
            </div>
            <p className="help">Import STEP, STP or STL files up to 32 MB.</p>
            <ProjectList library={library} changed={updateLibrary} selected={selectedModelId} running={runningModels}
              projects={[
                ...pendingProjects.map(id => ({ id, draft: true, name: savedDrafts.get(id)?.title || newProjects[id] || id,
                  kind: savedDrafts.get(id)?.replied ? 'Draft · Codex replied' : 'Draft' })),
                ...availableModels.map(model => ({ id: model.id, name: model.name, kind: model.sourcePath.endsWith('.stl') ? 'STL mesh' : 'CAD model' })),
              ]}
              open={(id, draft) => {
                if (draft && !newProjects[id]) rememberDraft(id, library.projects[id]?.name || savedDrafts.get(id)?.title || id)
                selectModel(id)
                if (draft) setExpanded(true)
              }}/>
            <details className="advanced"><summary>Advanced</summary>
              <button onClick={() => { setSheet(null); setTerminal(true) }}>Open workspace terminal</button>
            </details>
          </>}
          {sheet === 'parts' && currentManifest && <>
            <div className="rows">
              <button onClick={() => { selectViewport(null, null); setSheet(null) }}><Layers size={20}/><span>Whole model<small>{dimensions(currentManifest.bounds.size)}</small></span>{!selection && <Check size={18}/>}</button>
              {currentManifest.features.map(feature => {
                const hidden = hiddenBodies.has(feature.id)
                return <div key={feature.id} className="part-row">
                  <button className="part-select" disabled={hidden} onClick={() => {
                    selectViewport(feature.id, null)
                    setSelectionMode('body')
                    setSheet(null)
                  }}>
                    <span className="swatch" style={{ background: appearance.bodies[feature.id] || feature.color }}/>
                    <span>{feature.name}<small>{dimensions(feature.bounds.size)}{feature.volume != null && ' · ' + Number(feature.volume.toFixed(1)).toLocaleString() + ' mm³'}</small></span>
                    {selectedItems.some(item => item.featureId === feature.id) && <Check size={18}/>}
                  </button>
                  <button className="part-visibility" aria-label={`${hidden ? 'Show' : 'Hide'} ${feature.name}`} onClick={() => toggleBody(feature.id)}>
                    {hidden ? <EyeOff size={20}/> : <Eye size={20}/>}
                  </button>
                </div>
              })}
            </div>
            {hiddenBodies.size > 0 && <button className="restore-parts" onClick={() => changeVisibility(new Set(), true)}><Eye size={17}/>Show all bodies</button>}
            {selectedFace && <p>{selectedFace.name} · {selectedFace.surfaceType} · {selectedFace.area.toFixed(1)} mm²</p>}
            <p className="help">Tap an eye to hide or show a body. Hold a part in the viewer to isolate it. Exports include all bodies.</p>
          </>}
          {sheet === 'versions' && currentManifest && <VersionsPanel key={currentManifest.modelId} model={currentManifest.modelId} revision={currentManifest.revision}
            working={runningModels.includes(currentManifest.modelId)} restored={() => {
              setSheet(current => current === 'versions' ? null : current)
              retryPreview(attempt => attempt + 1)
              setNotice('Version restored')
            }}/>}
          {sheet === 'share' && currentManifest && <SharePanel key={currentManifest.revision}
            model={currentManifest} exportName={exportName || currentManifest.modelId}/>}
        </div>
      </dialog>
    </main>
  )
}

function SharePanel({ model, exportName }: { model: ModelManifest; exportName: string }) {
  const [exportQuality, setExportQuality] = useState<'standard' | 'fine'>('standard')
  const { handleExport, preparing, prepared, share, cancel, error } = useExportFile()
  const meshExport = (format: 'stl' | '3mf') => {
    if (format === 'stl' && (model.meshOnly || exportQuality === 'standard')) {
      return `/generated/models/${model.modelId}/model.stl?revision=${model.revision}`
    }
    const quality = model.meshOnly ? 'standard' : exportQuality
    return `/api/models/${model.modelId}/export.${format}?quality=${quality}&revision=${model.revision}`
  }

  return <>
    {!model.meshOnly && <fieldset className="export-quality" disabled={!!preparing || !!prepared}>
      <legend>STL &amp; 3MF quality</legend>
      <div>
        <button aria-pressed={exportQuality === 'standard'} onClick={() => setExportQuality('standard')}>Standard</button>
        <button aria-pressed={exportQuality === 'fine'} onClick={() => setExportQuality('fine')}>Fine</button>
      </div>
      <p>{exportQuality === 'fine' ? 'Finer curves from CAD. Larger files take longer to prepare.' : 'Standard print resolution. Preview settings only affect the viewer.'}</p>
    </fieldset>}
    {preparing || prepared ? <div className="export-status">
      <p role="status">{preparing ? 'Preparing ' + preparing + '…' : prepared?.file.name}</p>
      <div className="library-actions">
        <button className="secondary" onClick={cancel}>Cancel</button>
        {prepared && <button className="primary" onClick={() => void share()}><Share size={18}/>Share file</button>}
      </div>
    </div> : <div className="rows">
      {!model.meshOnly && <a onClick={handleExport} href={`/generated/models/${model.modelId}/model.step`} download={`${exportName}.step`}><FileBox/><span>STEP<small>Editable CAD geometry</small></span></a>}
      <a onClick={handleExport} href={meshExport('stl')} download={`${exportName}.stl`}><Box/><span>STL<small>{model.meshOnly ? 'Complete mesh' : 'Printable parts in one mesh'}</small></span></a>
      <a onClick={handleExport} href={meshExport('3mf')} download={`${exportName}.3mf`}><Package/><span>3MF<small>{model.meshOnly ? 'Original mesh in millimetres' : 'Printable solids in assembly position'}</small></span></a>
      {model.partsArchive && <a onClick={handleExport} href={model.partsArchive} download={`${exportName}-parts.zip`}><Package/><span>Parts ZIP<small>Individual parts for printing</small></span></a>}
    </div>}
    {error && <p className="chat-error" role="alert">{error}</p>}
  </>
}

function dimensions(size: number[]) {
  return size.map(n => Number(n.toFixed(1))).join(' × ') + ' mm'
}

export default App
