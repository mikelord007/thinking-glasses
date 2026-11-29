import {
  AudioInputSource, CreateStartUpPageContainer, DeviceConnectType, type EvenAppBridge, ListContainerProperty, ListItemContainerProperty,
  MenuContainerProperty, MenuItemProperty, OsEventTypeList, RebuildPageContainer, StartUpPageCreateResult, TextContainerProperty, TextContainerUpgrade,
  waitForEvenAppBridge,
} from '@evenrealities/even_hub_sdk'
import { clipBytes, glassesSafe, listItem, LIST_MAX_ITEMS, MENU_NAME_BYTES, TEXT_SAFE_BYTES } from '../../shared/glassesText'
import type { GlassesInput, GlassesPlatform, Lifecycle, Screen } from './platform'

// Layout on the 576x288 canvas. Exactly one container per page captures events.
const W = 576, H = 288, HEADER_H = 44
const IDS = { header: 1, body: 2, list: 3 }
const NAMES = { header: 'hdr', body: 'body', list: 'opts' }

/** Detect the Even App WebView (or the official simulator), which inject flutter_inappwebview. */
export async function detectEvenHub(timeoutMs = 1500): Promise<boolean> {
  const has = () => typeof (window as unknown as { flutter_inappwebview?: { callHandler?: unknown } }).flutter_inappwebview?.callHandler === 'function'
  if (has()) return true
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    await new Promise(r => setTimeout(r, 100))
    if (has()) return true
  }
  return false
}

function eventType(envelope?: { eventType?: OsEventTypeList }): OsEventTypeList | null {
  if (!envelope) return null
  // CLICK_EVENT is 0 and protobuf omits zero values, so a tap arrives with eventType undefined.
  return envelope.eventType ?? OsEventTypeList.CLICK_EVENT
}

export class EvenHubPlatform implements GlassesPlatform {
  readonly kind = 'evenhub' as const
  private created = false
  private current: Screen | null = null
  private inputCbs = new Set<(e: GlassesInput) => void>()
  private audioCbs = new Set<(p: Uint8Array) => void>()
  private lifeCbs = new Set<(e: Lifecycle) => void>()

  private constructor(private bridge: EvenAppBridge) {
    bridge.onEvenHubEvent(event => {
      const pcm = event.audioEvent?.audioPcm
      if (pcm) { this.audioCbs.forEach(cb => cb(pcm)); return }
      if (event.menuItemClickEvent?.itemID) { this.emit({ type: 'menu', id: event.menuItemClickEvent.itemID }); return }
      const list = eventType(event.listEvent)
      const text = eventType(event.textEvent)
      const sys = eventType(event.sysEvent)
      if (sys === OsEventTypeList.SYSTEM_EXIT_EVENT) return this.life('exit')
      if (sys === OsEventTypeList.ABNORMAL_EXIT_EVENT) return this.life('abnormal-exit')
      if (sys === OsEventTypeList.FOREGROUND_ENTER_EVENT) return this.life('foreground-enter')
      if (sys === OsEventTypeList.FOREGROUND_EXIT_EVENT) return this.life('foreground-exit')
      if (sys === OsEventTypeList.LONG_PRESS_EVENT) return this.emit({ type: 'longPress' })
      if (sys === OsEventTypeList.LONG_PRESS_RELEASE_EVENT) return this.emit({ type: 'longRelease' })
      if (sys === OsEventTypeList.IMU_DATA_REPORT) return
      // Double press first, from any envelope, so "back"/exit always works.
      if (list === OsEventTypeList.DOUBLE_CLICK_EVENT || text === OsEventTypeList.DOUBLE_CLICK_EVENT || sys === OsEventTypeList.DOUBLE_CLICK_EVENT) return this.emit({ type: 'double' })
      if (list === OsEventTypeList.CLICK_EVENT && event.listEvent) {
        const idx = event.listEvent.currentSelectItemIndex ?? 0
        return this.emit({ type: 'select', index: idx })
      }
      if (text === OsEventTypeList.SCROLL_TOP_EVENT || list === OsEventTypeList.SCROLL_TOP_EVENT) return this.emit({ type: 'up' })
      if (text === OsEventTypeList.SCROLL_BOTTOM_EVENT || list === OsEventTypeList.SCROLL_BOTTOM_EVENT) return this.emit({ type: 'down' })
      if (text === OsEventTypeList.CLICK_EVENT || sys === OsEventTypeList.CLICK_EVENT) return this.emit({ type: 'click' })
    })
    bridge.onDeviceStatusChanged(status => {
      if (status.connectType === DeviceConnectType.Connected) this.life('device-connected')
      if (status.connectType === DeviceConnectType.Disconnected || status.connectType === DeviceConnectType.ConnectionFailed) this.life('device-disconnected')
    })
    document.addEventListener('visibilitychange', () => this.life(document.hidden ? 'hidden' : 'visible'))
  }

  static async connect(): Promise<EvenHubPlatform> {
    const bridge = await waitForEvenAppBridge()
    return new EvenHubPlatform(bridge)
  }

  micLabel(source: 'glasses' | 'phone') { return source === 'glasses' ? 'Glasses mic' : 'Phone mic (fallback)' }

  private emit(e: GlassesInput) { this.inputCbs.forEach(cb => cb(e)) }
  private life(e: Lifecycle) { this.lifeCbs.forEach(cb => cb(e)) }

  private build(screen: Screen) {
    const header = new TextContainerProperty({
      containerID: IDS.header, containerName: NAMES.header, xPosition: 0, yPosition: 0, width: W, height: HEADER_H,
      borderWidth: 0, paddingLength: 6, content: clipBytes(glassesSafe(screen.header), 120), isEventCapture: 0,
    })
    const textObject: TextContainerProperty[] = [header]
    const listObject: ListContainerProperty[] = []
    const items = (screen.list ?? []).slice(0, LIST_MAX_ITEMS).map(listItem)
    const hasBody = screen.body !== undefined
    const listH = items.length ? Math.min(H - HEADER_H, 46 * Math.min(items.length, hasBody ? 3 : 5) + 10) : 0
    if (hasBody) {
      textObject.push(new TextContainerProperty({
        containerID: IDS.body, containerName: NAMES.body, xPosition: 0, yPosition: HEADER_H, width: W, height: H - HEADER_H - listH,
        borderWidth: 0, paddingLength: 8, content: clipBytes(glassesSafe(screen.body!), TEXT_SAFE_BYTES) || ' ',
        isEventCapture: items.length ? 0 : 1,
      }))
    }
    if (items.length) {
      listObject.push(new ListContainerProperty({
        containerID: IDS.list, containerName: NAMES.list, xPosition: 0, yPosition: hasBody ? H - listH : HEADER_H, width: W, height: listH,
        borderWidth: 0, paddingLength: 4, isEventCapture: 1,
        itemContainer: new ListItemContainerProperty({ itemCount: items.length, itemWidth: W - 16, isItemSelectBorderEn: 1, itemName: items }),
      }))
    }
    if (!hasBody && !items.length) header.isEventCapture = 1
    const menuObject = screen.menu?.length
      ? new MenuContainerProperty({ menuItems: screen.menu.slice(0, 10).map(m => new MenuItemProperty({ itemID: m.id, itemName: clipBytes(glassesSafe(m.name), MENU_NAME_BYTES) })) })
      : undefined
    return { containerTotalNum: textObject.length + listObject.length, textObject, listObject, menuObject }
  }

  async show(screen: Screen) {
    this.current = screen
    const page = this.build(screen)
    if (!this.created) {
      const r = await this.bridge.createStartUpPageContainer(new CreateStartUpPageContainer(page))
      if (r === StartUpPageCreateResult.success) { this.created = true; return }
      // After a WebView reload the startup page may already exist; a rebuild then succeeds.
      if (await this.bridge.rebuildPageContainer(new RebuildPageContainer(page))) { this.created = true; return }
      throw new Error(`createStartUpPageContainer failed (${r})`)
    }
    const ok = await this.bridge.rebuildPageContainer(new RebuildPageContainer(page))
    if (!ok) throw new Error('rebuildPageContainer failed')
  }

  async updateBody(text: string) {
    if (!this.current || this.current.body === undefined) return
    this.current = { ...this.current, body: text }
    await this.bridge.textContainerUpgrade(new TextContainerUpgrade({ containerID: IDS.body, containerName: NAMES.body, content: clipBytes(glassesSafe(text), TEXT_SAFE_BYTES) || ' ' }))
  }

  async startMic(source: 'glasses' | 'phone') {
    return this.bridge.audioControl(true, source === 'glasses' ? AudioInputSource.Glasses : AudioInputSource.Phone)
  }

  async stopMic() { await this.bridge.audioControl(false) }

  onInput(cb: (e: GlassesInput) => void) { this.inputCbs.add(cb); return () => { this.inputCbs.delete(cb) } }
  onAudio(cb: (p: Uint8Array) => void) { this.audioCbs.add(cb); return () => { this.audioCbs.delete(cb) } }
  onLifecycle(cb: (e: Lifecycle) => void) { this.lifeCbs.add(cb); return () => { this.lifeCbs.delete(cb) } }

  async exit() { await this.bridge.shutDownPageContainer(1) }

  /** Bridge-backed key/value storage (mirrors localStorage for the auth token). */
  async storageGet(key: string): Promise<string | null> { try { return (await this.bridge.getLocalStorage(key)) || null } catch { return null } }
  async storageSet(key: string, value: string) { try { await this.bridge.setLocalStorage(key, value) } catch { /* ignore */ } }
}
