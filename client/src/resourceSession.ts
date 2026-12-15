import { emptyCoreFuelQueue, transferCoreFuel, type FuelTransfer } from './coreFuelQueue.ts'
import { activeFuelEnergy, scoutFuelCatalog } from './scoutCountedFuel.ts'
import { BENCH_INPUT_ID } from './gearBench.ts'
import { craftingAvailable, exactCraftingCounts, reserveCraftingIngredients, type CraftingIngredients } from './craftingSources.ts'
import { FABRICATOR_INPUT_ID } from './scoutFabricator.ts'
import { constructionWorld, freshLockerBuild, LOCKER_BUILD, LOCKER_CARGO_ID, LOCKER_MOUNT_ID, lockerClear, lockerFunded, PLAYTEST_CONSTRUCTION_STORES, PLAYTEST_MAINTENANCE } from './scoutConstructionPlaytest.ts'
import { countedRepairIngredients, ingredientGrams, type CountedMaintenance } from './countedMaintenance.ts'
import * as resourceInventoryCommands from './resourceInventoryCommands.ts'
import { synchronizeDeposits } from './resourceDeposits.ts'
import { advanceResourceSession, type ResourceTickControl } from './resourceTick.ts'
import { type GearCommand } from './scoutEquipment.ts'
import { recordVisit, validateJournal } from './expeditionJournal.ts'
import { type WalkingFix, type FieldMark } from './exploration.ts'
import { isDepositId, type PlanetDeposit } from './planetDeposits.ts'
import { surfaceRegion, type SurfaceLocation } from './surfaceCoordinates.ts'
import { resolveSurface, validateSurfaceClearance, type SiteStates } from './surfaceSite.ts'
import { synchronizeDoor } from './scoutDoor.ts'
import { captureScout, decodeScout } from './scoutSave.ts'
import { type ScoutAction } from './scoutLocation.ts'
import { freshHazards, validateHazards, hazardRates, type HazardState, type HazardSource, type HazardEvent, type ProtectionModule } from './hazards.ts'
import { freshSurvival, recoverOffline, validateSurvival, survivalPolicy, type SurvivalState } from './survival.ts'
import { outstandingConstruction, resourceLedgerMass, validateResourceLedger, type ResourceStoreCatalog, type ResourceTransfer } from './resourceLedger.ts'
import { SCOUT_RESOURCE_CONTAINER_ID, SCOUT_RESOURCE_STORES, WHOLE_RESOURCE_STORES } from './scoutResourceContainer.ts'
import { SCOUT_CORE_FUEL_ID, validateCoreConservation, type CorePowerRequest, type CorePowerResult } from './scoutEnergyCore.ts'
import { LOCAL_PLAYER, type CockpitState } from './cockpit.ts'
import { addCountItem, carriedMaterialGrams, sourceMass, registerCountItems, type CountItemCatalog, resourceInventoryUsage, type ResourceDeposit } from './resourceInventory.ts'
import { BASE_MINING_WORK, extractionWork, initialCountedSource } from './resourceGathering.ts'
import { walkingFrames } from './topDownFrames.ts'
import { interactionInReach } from './topDownInteraction.ts'
import { PLAYER_ID, type TopDownState } from './topDownRuntime.ts'
import { RESOURCE_SAVE_KEY, RESOURCE_CATALOG, ITEM_CATALOG, RESOURCE_SOURCES, WHOLE_CARGO_VERSION, WHOLE_ITEM_CATALOG, type ResourceSave, type ResourceStorage } from './resourceCatalog.ts'
import { serializeForDecode, serialize, integer, materializeSite, validateMiningWork, sourceDefinitions, safeLocation, captureResourceSites } from './resourceSaveLocation.ts'
import { decodeResourceSave, freshResourceSave } from './resourceSave.ts'
import * as resourceMarkerCommands from './resourceMarkerCommands.ts'
import * as resourceMachineCommands from './resourceMachineCommands.ts'
import * as resourceScoutCommands from './resourceScoutCommands.ts'
export { RESOURCE_SAVE_KEY, RESOURCE_CATALOG_VERSION, RESOURCE_CATALOG, ITEM_CATALOG, WHOLE_ITEM_CATALOG, RESOURCE_SOURCES, type ResourceSave, type ResourceStorage } from './resourceCatalog.ts'
export { decodeResourceSave } from './resourceSave.ts'
export { resourcePayload, withResourcePayload } from './resourcePayload.ts'

/** Single-writer local session. Browser adapter holds a Web Lock for its lifetime.
 * One synchronous storage replacement commits inventory + source + location.
 * Publish only after it succeeds; a failed/stale write stops gathering.
 */
export class ResourceSession {
  /** Durable observations share the resource/ship transaction and writer. */
  get fieldMarks(): readonly FieldMark[] { return this.snapshot.journal.marks }
  walkingFix: WalkingFix | null = null
  markField(name: string, note: string, landmarkId?: string): boolean {
    return resourceMarkerCommands.markField(this, next => this.commit(next), name, note, landmarkId)
  }
  markerDeploymentDenial(): string | null {
    return resourceMarkerCommands.markerDeploymentDenial(this)
  }
  deployMarker(name: string, revision: number, positionId: string): boolean {
    return resourceMarkerCommands.deployMarker(this, next => this.commit(next), name, revision, positionId)
  }
  renameMarker(id: string, name: string, revision: number): boolean {
    return resourceMarkerCommands.renameMarker(this, next => this.commit(next), id, name, revision)
  }

  world: TopDownState
  snapshot: ResourceSave
  survival: SurvivalState
  hazards: HazardState = freshHazards()
  hazardEvents: HazardEvent[] = []
  environmentDamageHpPerSecond = 0
  private sources: HazardSource[] | null = null
  equipped = false
  activeSourceId: string | null = null
  private miningWork: Record<string, number> = {}
  get progressTicks() { return this.activeSourceId ? (this.miningWork[this.activeSourceId] ?? 0) / BASE_MINING_WORK : 0 }
  feedback = ''
  error = ''
  lastSavedRevision: number | undefined
  private persisted: string | null = null
  private checkpointTick = 0
  private readonly storage: ResourceStorage
  private readonly storeDefinitions: ResourceStoreCatalog
  private readonly now: () => number
  readonly itemCatalog: CountItemCatalog
  private readonly directCraftingFixture: boolean
  readonly maintenance: CountedMaintenance
  constructor(storage: ResourceStorage, world: TopDownState, storeDefinitions: ResourceStoreCatalog = SCOUT_RESOURCE_STORES, itemDefinitions: CountItemCatalog = ITEM_CATALOG, now: () => number = () => Math.floor(Date.now()), newJourney?: { expectedSave: string | null; wholeCargo?: boolean; lockerPlaytest?: boolean; countedMachines?: boolean }, maintenance: CountedMaintenance = {}, directCraftingFixture = false) {
    this.now = now
    this.directCraftingFixture = directCraftingFixture
    this.maintenance = structuredClone(maintenance)
    this.survival = freshSurvival(now())
    this.itemCatalog = registerCountItems(itemDefinitions)
    this.storeDefinitions = structuredClone(storeDefinitions)
    this.storage = storage
    this.world = world
    this.snapshot = freshResourceSave(world, storeDefinitions, this.itemCatalog, this.survival, this.hazards)
    try {
      try {
        this.persisted = storage.getItem(RESOURCE_SAVE_KEY)
      } catch {
        this.error = 'Browser storage is unavailable. The expedition is paused.'
        return
      }
      if (newJourney && this.persisted !== newJourney.expectedSave) {
        this.error = 'The saved expedition changed before confirmation. Review the current save and try again.'
        return
      }
      const saved = !newJourney && this.persisted !== null ? JSON.parse(this.persisted) : undefined
      if (newJourney?.wholeCargo || saved?.catalogVersion === WHOLE_CARGO_VERSION) {
        const countedMachines = newJourney?.countedMachines || !!saved && Object.hasOwn(saved, 'coreFuel')
        const lockerPlaytest = newJourney?.lockerPlaytest || saved && Object.hasOwn(saved, 'lockerBuild')
        if (lockerPlaytest) {
          this.storeDefinitions = { ...this.storeDefinitions, ...PLAYTEST_CONSTRUCTION_STORES }
          this.maintenance = PLAYTEST_MAINTENANCE
        }
        this.itemCatalog = registerCountItems({ ...this.itemCatalog, ...WHOLE_ITEM_CATALOG })
        const definitions: Record<string, ResourceStoreCatalog[string]> = { ...this.storeDefinitions, ...WHOLE_RESOURCE_STORES }
        if (this.directCraftingFixture || countedMachines) {
          delete definitions[FABRICATOR_INPUT_ID]
          delete definitions[BENCH_INPUT_ID]
        }
        if (countedMachines) delete definitions[SCOUT_CORE_FUEL_ID]
        this.storeDefinitions = definitions
        this.snapshot = freshResourceSave(world, this.storeDefinitions, this.itemCatalog, this.survival, this.hazards, WHOLE_CARGO_VERSION)
        if (lockerPlaytest) this.snapshot = { ...this.snapshot, lockerBuild: freshLockerBuild }
        if (countedMachines) this.snapshot = { ...this.snapshot, coreFuel: emptyCoreFuelQueue() }
      }
      if (this.wholeCargo && this.maintenance.repair) {
        for (const [id, count] of Object.entries(countedRepairIngredients(this.maintenance.repair, '1000/1'))) ingredientGrams(id, count, this.itemCatalog)
      }
      validateResourceLedger(this.snapshot, this.snapshot.sources, this.storeDefinitions, RESOURCE_CATALOG, this.itemCatalog, this.wholeCargo ? this.maintenance : undefined)
      if (!newJourney && this.persisted !== null) {
        this.snapshot = decodeResourceSave(this.persisted, world, this.storeDefinitions, this.itemCatalog, this.maintenance)
        this.survival = this.snapshot.survival
        this.miningWork = { ...this.snapshot.miningWork }
        this.hazards = this.snapshot.hazards
        const restored = decodeScout(serializeForDecode(this.snapshot.scout))
        Object.assign(world.scoutLocation, restored)
        world = { ...world, frames: this.snapshot.location.anchor.chart ? walkingFrames(restored.frames,surfaceRegion(restored.surface,restored.surface.definition),this.snapshot.location.anchor.chart) : restored.frames, tick: Math.max(restored.ship.tick, this.snapshot.core.tick) }
        const location = this.snapshot.location
        this.world = materializeSite(synchronizeDoor({ ...world, entities: world.entities.map(e => e.id === PLAYER_ID ? { ...e, anchor: location.anchor } : e),
          camera: { ...world.camera, anchor: location.anchor }, player: { facing: location.facing, mode: 'standing', targetId: null }, feedback: 'Saved expedition restored. Gathering is stopped.' }), this.snapshot.sites)
      }
      if (newJourney) {
        this.syncDeposits()
        this.commit(this.snapshot)
        return
      }
      if (this.persisted !== null && JSON.parse(this.persisted).version >= 6) {
        const recovered = recoverOffline(this.survival, now())
        if (recovered.fatigue !== this.survival.fatigue) this.commit({ ...this.snapshot, survival: recovered })
        this.survival = this.snapshot.survival
      } else if (this.persisted !== null) {
        this.survival = freshSurvival(now())
        this.snapshot = { ...this.snapshot, hazards: this.hazards, survival: this.survival }
      }
      if (this.snapshot.lockerBuild) this.world = constructionWorld(this.world, this.snapshot.lockerBuild)
      this.syncDeposits()
    } catch {
      this.error = 'Saved expedition could not be loaded safely. Existing data kept. Export the save before recovery.'
    }
  }
  private depositKey = ''
  private deposits: readonly PlanetDeposit[] = []
  /** Unmodified baselines remain disposable. Only worked sources enter saves. */
  source(id: string): ResourceDeposit | undefined {
    return this.snapshot.sources[id] ?? this.initialSource(id)
  }
  private initialSource(id: string): ResourceDeposit | undefined {
    const source = RESOURCE_SOURCES[id] ?? this.deposits.find(deposit => deposit.initial.id === id)?.initial
    return source && this.wholeCargo ? initialCountedSource(source, this.itemCatalog) : source
  }
  sourceInitialGrams(id: string): number | undefined {
    const source = this.initialSource(id)
    return source && sourceMass(source, this.itemCatalog)
  }
  sourceRemainingGrams(id: string): number | undefined {
    const source = this.source(id)
    return source && sourceMass(source, this.itemCatalog)
  }
  /** Exact per-source debit journal for the aggregate save adapter (P07). */
  sourceDeltas(): Readonly<Record<string, number>> {
    const definitions = sourceDefinitions(this.snapshot.sources, this.wholeCargo ? this.itemCatalog : undefined)
    return Object.fromEntries(Object.entries(this.snapshot.sources).map(([id, source]) => [id, sourceMass(definitions[id]!, this.itemCatalog) - sourceMass(source, this.itemCatalog)]).filter(([, grams]) => grams !== 0))
  }
  private syncDeposits(): void {
    const next = synchronizeDeposits(this.world, this.depositKey, this.deposits)
    this.world = next.world
    this.depositKey = next.key
    this.deposits = next.deposits
  }
  private captureSites(sites: SiteStates): SiteStates {
    return captureResourceSites(this.world, sites)
  }
  private commit(next: ResourceSave): boolean {
    if (this.error) return false
    try {
      if (this.storage.getItem(RESOURCE_SAVE_KEY) !== this.persisted) throw new Error('Save changed in another session')
      const sites = this.captureSites(next.sites)
      if (this.world.scoutLocation.binding) validateSurfaceClearance(resolveSurface(this.world.scoutLocation.surface), this.world.entities.filter(e => e.layer === 'terrain'))
      const definitions = sourceDefinitions(next.sources, this.wholeCargo ? this.itemCatalog : undefined)
      const depleted = (id: string, source: ResourceDeposit) => sourceMass(source, this.itemCatalog) !== sourceMass(definitions[id]!, this.itemCatalog)
      const sources = Object.fromEntries(Object.entries(next.sources).filter(([id, source]) => !isDepositId(id) || depleted(id, source) || this.miningWork[id] || id === this.activeSourceId).sort(([a], [b]) => a.localeCompare(b)))
      const candidate: ResourceSave = { ...next, sources, journal: validateJournal(recordVisit(next.journal, this.world), sites), sites, siteId: this.world.scoutLocation.siteId, scout: captureScout(this.world.scoutLocation), miningWork: validateMiningWork(this.miningWork, next.sources), survival: { ...next.survival, offlineAtMs: Math.max(next.survival.offlineAtMs, this.now()) }, revision: integer(this.snapshot.revision + 1), location: safeLocation(this.world) }
      validateResourceLedger(candidate, sourceDefinitions(candidate.sources, this.wholeCargo ? this.itemCatalog : undefined), this.storeDefinitions, RESOURCE_CATALOG, this.itemCatalog, this.wholeCargo ? this.maintenance : undefined)
      validateCoreConservation(candidate.core, candidate.convertedGrams, candidate.coreFuel ? activeFuelEnergy(this.itemCatalog, candidate.coreFuel) : 0n)
      validateSurvival(candidate.survival)
      validateHazards(candidate.hazards)
      // Registered active baselines are useful to the live ledger, but only
      // depleted mass or source-bound partial work belongs in durable storage.
      const durableSources = Object.fromEntries(Object.entries(sources).filter(([id, source]) => !isDepositId(id) || depleted(id, source) || this.miningWork[id]))
      const raw = serialize({ ...candidate, sources: durableSources })
      // Validate the whole location/site/ship boundary before replacing storage.
      decodeResourceSave(raw, this.world, this.storeDefinitions, this.itemCatalog, this.maintenance)
      this.storage.setItem(RESOURCE_SAVE_KEY, raw)
      this.persisted = raw
      this.lastSavedRevision = candidate.revision
      this.snapshot = candidate
      if (candidate.lockerBuild) this.world = constructionWorld(this.world, candidate.lockerBuild)
      this.survival = candidate.survival
      this.hazards = candidate.hazards
      this.checkpointTick = this.world.tick
      return true
    } catch {
      this.activeSourceId = null
      this.miningWork = { ...this.snapshot.miningWork }
      this.survival = this.snapshot.survival
      this.hazards = this.snapshot.hazards
      this.hazardEvents = []
      this.error = 'Saving failed or the save changed elsewhere. Gathering paused; reload after resolving storage access.'
      return false
    }
  }
  scoutCommandDenial(revision = this.snapshot.revision, cockpitSession = this.world.cockpit, actorId = LOCAL_PLAYER, takeoff = true): string | null {
    return resourceScoutCommands.scoutCommandDenial(this, revision, cockpitSession, actorId, takeoff)
  }
  bodyDefinition(bodyId: string) {
    return resourceScoutCommands.bodyDefinition(this, bodyId)
  }
  currentEnvironment(world = this.world) {
    return resourceScoutCommands.currentEnvironment(this, world)
  }
  environmentAt(location: SurfaceLocation) {
    return resourceScoutCommands.environmentAt(this, location)
  }
  environmentSummary(bodyId: string) {
    return resourceScoutCommands.environmentSummary(this, bodyId)
  }
  scoutActionDenial(action: ScoutAction, revision = this.snapshot.revision, cockpitSession = this.world.cockpit, actorId = LOCAL_PLAYER): string | null {
    return resourceScoutCommands.scoutActionDenial(this, action, revision, cockpitSession, actorId)
  }
  landingPreview(bodyId: string): { denial: string | null; surface?: SurfaceLocation } {
    return resourceScoutCommands.landingPreview(this, bodyId)
  }
  transitionScout(action: ScoutAction, revision: number, cockpitSession: CockpitState, actorId = LOCAL_PLAYER): boolean {
    return resourceScoutCommands.transitionScout(this, next => this.commit(next), () => this.syncDeposits(), action, revision, cockpitSession, actorId)
  }
  toggleBoardingDoor(revision: number): boolean {
    return resourceScoutCommands.toggleBoardingDoor(this, next => this.commit(next), revision)
  }
  /** Future environment adapter boundary. Sources are sampled, never restored as live planet data. */
  /** Domain adapter for #920 UI. Revalidate physical admission and carry/storage capacity at publication. */
  changeEquipment(command: GearCommand, revision: number): boolean {
    return resourceInventoryCommands.changeEquipment(this, next => this.commit(next), command, revision)
  }
  setHazardSources(sources: readonly HazardSource[]): void {
    hazardRates(sources)
    this.sources = structuredClone([...sources])
  }
  /** Explicit module declaration boundary; production has no caller or default equipment. */
  addProtection(module: Omit<ProtectionModule, 'remaining'>): boolean {
    return resourceInventoryCommands.addProtection(this, next => this.commit(next), module)
  }
  /** Domain rejection leaves the current save usable; storage failure blocks writes. */
  transfer(request: ResourceTransfer): boolean {
    return resourceInventoryCommands.transfer(this, next => this.commit(next), this.storeDefinitions, request)
  }
  get lockerState() {
    const build = this.snapshot.lockerBuild
    if (!build) return undefined
    if (!build.placed) return 'mount'
    if (build.completedTicks === LOCKER_BUILD.ticks) return 'installed'
    return lockerFunded(this.snapshot.stores[LOCKER_MOUNT_ID]!) ? 'assembling' : 'awaiting'
  }
  changeLockerPlan(place: boolean, revision: number): boolean {
    try {
      if (revision !== this.snapshot.revision) throw Error('Stale construction revision')
      const target = this.world.entities.find(entity => entity.id === LOCKER_MOUNT_ID)
      const player = this.world.entities.find(entity => entity.id === PLAYER_ID)!
      if (!target || this.world.cockpit.view !== 'world' || this.world.player.mode === 'seated' || this.world.scoutLocation.ship.mode === 'destroyed' ||
        player.anchor.frame !== target.anchor.frame || !interactionInReach(player.anchor, target, this.world.frames) || !survivalPolicy(this.survival).canWork) throw Error('Approach the locker mount inside Scout')
      if (place) {
        if (this.lockerState !== 'mount' || !lockerClear(this.world)) throw Error('The locker mount must be clear before placing the placeholder')
        return this.commit({ ...this.snapshot, lockerBuild: { placed: true, completedTicks: 0 } })
      }
      if (this.lockerState !== 'awaiting') throw Error('The locker has already started assembly')
      const store = this.snapshot.stores[LOCKER_MOUNT_ID]!
      let inventory = this.snapshot.inventory
      for (const [id, count] of Object.entries(store.items!)) inventory = addCountItem(inventory, id, count, RESOURCE_CATALOG, this.itemCatalog)
      return this.commit({ ...this.snapshot, inventory, stores: { ...this.snapshot.stores, [LOCKER_MOUNT_ID]: { ...store, items: {} } }, lockerBuild: freshLockerBuild })
    } catch (error) { this.feedback = (error as Error).message; return false }
  }
  constructionRequirements(siteId: string) {
    return this.wholeCargo && Object.hasOwn(this.storeDefinitions, siteId) ? this.storeDefinitions[siteId]?.constructionRequirements : undefined
  }
  constructionRemaining(siteId: string): Readonly<Record<string, number>> {
    const definition = this.storeDefinitions[siteId]
    const site = this.snapshot.stores[siteId]
    if (!definition || !site) throw Error('Unknown construction placeholder')
    return outstandingConstruction(site, definition, RESOURCE_CATALOG, this.itemCatalog)
  }
  contributeConstruction(siteId: string, itemId: string, count: number, revision: number): boolean {
    const definition = this.storeDefinitions[siteId]
    if (siteId === LOCKER_MOUNT_ID && this.lockerState !== 'awaiting') {
      this.feedback = 'Place the locker placeholder before contributing'
      return false
    }
    if (!definition?.constructionRequirements || !Object.hasOwn(definition.constructionRequirements, itemId) || !Object.hasOwn(this.itemCatalog, itemId) ||
      !Number.isSafeInteger(count) || count < 1) {
      this.feedback = 'Choose a required material and a positive whole item count.'
      return false
    }
    return this.transfer({
      revision, from: { kind: 'player' }, to: { kind: 'store', id: siteId },
      resourceId: itemId, grams: count * this.itemCatalog[itemId]!.gramsPerItem,
    })
  }
  depositBenchInput(resourceId:string, grams:number, revision:number): boolean {
    return resourceMachineCommands.depositBenchInput(this, resourceId, grams, revision)
  }
  withdrawBenchInput(resourceId:string, grams:number, revision:number): boolean {
    return resourceMachineCommands.withdrawBenchInput(this, resourceId, grams, revision)
  }
  get usesDirectCrafting(): boolean { return this.wholeCargo && (this.directCraftingFixture || !!this.snapshot.coreFuel) }
  private get craftingAccess() {
    const authorizedContainerIds = new Set([SCOUT_RESOURCE_CONTAINER_ID])
    if (this.lockerState === 'installed') authorizedContainerIds.add(LOCKER_CARGO_ID)
    return { shipId: this.world.frames.ship.id, authorizedContainerIds }
  }
  availableCraftingItems(id: string): number {
    return craftingAvailable(this.snapshot, this.storeDefinitions, this.craftingAccess, id)
  }
  reserveCrafting(grams: CraftingIngredients, revision: number) {
    return this.reserveCraftingCounts(exactCraftingCounts(grams, this.itemCatalog), revision)
  }
  reserveCraftingCounts(counts: CraftingIngredients, revision: number) {
    if (!this.usesDirectCrafting) throw Error('Direct crafting is unavailable')
    const player = this.world.entities.find(entity => entity.id === PLAYER_ID)
    if (player?.anchor.frame !== this.world.frames.ship.id || this.world.cockpit.view !== 'world' || this.world.scoutLocation.ship.mode === 'destroyed') throw Error('Enter Scout to craft')
    return reserveCraftingIngredients(this.snapshot, revision, this.storeDefinitions, this.craftingAccess,
      counts, RESOURCE_CATALOG, this.itemCatalog)
  }
  startBench(recipeId:string, revision:number): boolean {
    return resourceMachineCommands.startBench(this, next => this.commit(next), recipeId, revision)
  }
  startSuitRepair(suitId:string, amount:string, revision:number): boolean {
    return resourceMachineCommands.startSuitRepair(this, next => this.commit(next), suitId, amount, revision)
  }
  get nextToolUpgrade() { return this.wholeCargo ? this.maintenance.toolUpgrades?.[this.snapshot.toolUpgrades?.length ?? 0] : undefined }
  get miningWorkUnits(): number {
    const level = this.snapshot.toolUpgrades?.length ?? 0
    const work = this.maintenance.toolUpgrades?.[level - 1]?.workUnitsPerTick ?? BASE_MINING_WORK
    return Math.floor(survivalPolicy(this.survival).miningUnits * work / BASE_MINING_WORK)
  }
  upgradeGatheringTool(recipeId: string, revision: number): boolean {
    return resourceMachineCommands.upgradeGatheringTool(this, next => this.commit(next), recipeId, revision)
  }
  claimBench(jobId:number, revision:number): boolean {
    return resourceMachineCommands.claimBench(this, next => this.commit(next), jobId, revision)
  }
  depositFabricatorInput(resourceId: string, grams: number, revision: number): boolean {
    return resourceMachineCommands.depositFabricatorInput(this, resourceId, grams, revision)
  }
  withdrawFabricatorInput(resourceId: string, grams: number, revision: number): boolean {
    return resourceMachineCommands.withdrawFabricatorInput(this, resourceId, grams, revision)
  }
  startFabricator(recipeId: string, revision: number): boolean {
    return resourceMachineCommands.startFabricator(this, next => this.commit(next), recipeId, revision)
  }
  claimFabricator(jobId: number, revision: number): boolean {
    return resourceMachineCommands.claimFabricator(this, next => this.commit(next), jobId, revision)
  }
  /** Generic adapter boundary for future item producers/consumers. No auto-equip or player grants. */
  changeItem(action: 'add' | 'remove', id: string, count: number, revision: number): boolean {
    return resourceInventoryCommands.changeItem(this, next => this.commit(next), action, id, count, revision)
  }
  /** Explicit exact grams, with the same atomic save and stale-revision guard as mining. */
  deposit(resourceId: string, grams: number, revision: number): boolean {
    return this.transfer({ revision, from: { kind: 'player' }, to: { kind: 'store', id: SCOUT_RESOURCE_CONTAINER_ID }, resourceId, grams })
  }
  withdraw(resourceId: string, grams: number, revision: number): boolean {
    return this.transfer({ revision, from: { kind: 'store', id: SCOUT_RESOURCE_CONTAINER_ID }, to: { kind: 'player' }, resourceId, grams })
  }
  /** Transfer only unconverted Core fuel through player cargo and the shared revision gate. */
  changeCoreFuel(command: FuelTransfer): boolean {
    try {
      const player = this.world.entities.find(entity => entity.id === PLAYER_ID)
      const core = this.world.entities.find(entity => entity.id === 'scout:core')
      const queue = this.snapshot.coreFuel
      if (!queue || this.error || this.world.scoutLocation.ship.mode === 'destroyed' || !survivalPolicy(this.survival).canWork || !player || !core ||
        player.anchor.frame !== this.world.frames.ship.id || this.world.cockpit.view !== 'world' ||
        this.world.player.mode === 'seated' || !interactionInReach(player.anchor, core, this.world.frames)) {
        throw Error('Approach the Energy Core inside Scout')
      }
      const candidate = transferCoreFuel(scoutFuelCatalog(this.itemCatalog), queue, this.snapshot.inventory,
        this.snapshot.revision, command, RESOURCE_CATALOG, this.itemCatalog)
      return this.commit({ ...this.snapshot, inventory: candidate.inventory, coreFuel: candidate.queue })
    } catch (error) { this.feedback = (error as Error).message; return false }
  }
  depositCoreFuel(resourceId: string, grams: number, revision: number): boolean {
    return this.transfer({ revision, from: { kind: 'player' }, to: { kind: 'store', id: SCOUT_CORE_FUEL_ID }, resourceId, grams })
  }
  withdrawCoreFuel(resourceId: string, grams: number, revision: number): boolean {
    return this.transfer({ revision, from: { kind: 'store', id: SCOUT_CORE_FUEL_ID }, to: { kind: 'player' }, resourceId, grams })
  }
  /** Explicit terminal-only fresh character. The world ledger and depletion survive. */
  freshRun(): boolean {
    return resourceInventoryCommands.freshRun(this, next => this.commit(next), () => this.now())
  }
  payload() {
    return resourceLedgerMass(this.snapshot, this.world.frames.ship.id,
      this.world.entities.find(e => e.id === PLAYER_ID)!.anchor.frame === this.world.frames.ship.id, RESOURCE_CATALOG, this.itemCatalog, this.maintenance)
  }
  checkpoint(): void {
    if (serialize(this.captureSites(this.snapshot.sites)) !== serialize(this.snapshot.sites) || serialize(captureScout(this.world.scoutLocation)) !== serialize(this.snapshot.scout) || serialize(this.miningWork) !== serialize(this.snapshot.miningWork) || serialize(safeLocation(this.world)) !== serialize(this.snapshot.location) || serialize(this.survival) !== serialize(this.snapshot.survival) || serialize(this.hazards) !== serialize(this.snapshot.hazards)) this.commit({ ...this.snapshot, hazards: this.hazards, survival: this.survival })
  }
  upgrade(capacityGrams: number, capacitySlots: number): boolean {
    return resourceInventoryCommands.upgrade(this, next => this.commit(next), capacityGrams, capacitySlots)
  }
  cancel(message = this.wholeCargo ? 'Gathering stopped. Completed items are saved.' : 'Gathering stopped. Completed grams are saved.'): void {
    const wasGathering = this.activeSourceId !== null
    if (wasGathering) this.feedback = message
    this.activeSourceId = null
    if (wasGathering) this.checkpoint()
  }
  toggleTool(): void {
    this.cancel()
    this.equipped = !this.equipped
    this.feedback = this.equipped ? 'Gathering tool equipped · approach a source, then Gather [E].' : 'Gathering tool stowed.'
  }
  get wholeCargo(): boolean { return this.snapshot.catalogVersion === WHOLE_CARGO_VERSION }
  materialGrams(id: string): number { return carriedMaterialGrams(this.snapshot.inventory, id, this.itemCatalog) }
  get extractionTicks(): number {
    const source = this.activeSourceId ? this.source(this.activeSourceId) : undefined
    return extractionWork(source) / BASE_MINING_WORK
  }
  gatheringBlocked(id: string): string {
    const source = this.source(id)
    if (!source || (source.remainingCount ?? source.remainingGrams) === 0) return 'Source depleted. No material remains.'
    const inventory = this.snapshot.inventory
    if (source.remainingCount !== undefined) {
      try { addCountItem(inventory, source.resourceId, 1, RESOURCE_CATALOG, this.itemCatalog) }
      catch { return 'Inventory full: next whole item exceeds the weight or slot limit.' }
      return ''
    }
    const used = resourceInventoryUsage(inventory, RESOURCE_CATALOG, this.itemCatalog)
    const mass = used.grams >= inventory.capacityGrams
    const slots = !inventory.quantities[source.resourceId] && used.slots >= inventory.capacitySlots
    return mass || slots ? `Inventory full: ${mass && slots ? 'weight and slot' : mass ? 'weight' : 'slot'} limit. Remaining material stays in the source.` : ''
  }
  start(id: string | null): void {
    if (this.activeSourceId) { this.cancel(); return }
    if (this.error || !survivalPolicy(this.survival).canWork || !this.equipped) return
    const target = this.world.entities.find(e => e.id === id), player = this.world.entities.find(e => e.id === PLAYER_ID)!
    if (!this.world.scoutLocation.binding || !target?.source || !id || this.world.player.mode === 'seated' || this.world.cockpit.view !== 'world' || !interactionInReach(player.anchor, target, this.world.frames)) {
      this.feedback = 'No resource source in reach.'; return
    }
    const initial = this.source(id)
    if (!initial) { this.feedback = 'No resource source in reach.'; return }
    const blocked = this.gatheringBlocked(id)
    if (blocked) { this.feedback = blocked; return }
    this.activeSourceId = id
    if (!this.snapshot.sources[id] && !this.commit({ ...this.snapshot, survival: this.survival, hazards: this.hazards, sources: { ...this.snapshot.sources, [id]: initial } })) return
    this.world = { ...this.world, selectedId: id, player: { ...this.world.player, mode: 'interacting', targetId: id } }
    this.feedback = 'Gathering. Move or Escape to stop; partial work saved.'
  }
  /** One consumer receipt per committed world tick; no UI-owned energy timer. */
  corePowerTick: number | null = null
  corePower: CorePowerResult = { status: 'idle', consumer: 'idle', drawnJ60: 0, generatedJ: 0, convertedGrams: {} }
  private readonly tickControl: ResourceTickControl = {
    sources: () => this.sources,
    miningWork: () => this.miningWork,
    checkpointTick: () => this.checkpointTick,
    checkpointAt: tick => { this.checkpointTick = tick },
    commit: next => this.commit(next),
    syncDeposits: () => this.syncDeposits(),
    blocked: id => this.gatheringBlocked(id),
  }
  advance(next: TopDownState, power: CorePowerRequest = { watts: 0 }): TopDownState {
    return advanceResourceSession(this, this.tickControl, next, power)
  }
}