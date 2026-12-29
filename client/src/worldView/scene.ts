import * as Three from 'three'
import { bodyPalette } from '../bodyPalette.ts'
import { selectSite, siteBody, siteDirection, type SiteSelection, type Trajectory } from './navigation.ts'
import { visibleObject, visibleObjects, type VisibleObject, type VisibleWorld, type ViewState } from './model.ts'

const units = 1e6
/** The same as the swatches in viewport.css. */
const trailColors = { ship: '#78e9fa', body: '#e8bc7e', plan: '#ff8ad1', after: '#ff8ad1' } as const satisfies Record<Trajectory['kind'], string>
/** Without a star in view, bodies are lit from here. */
const defaultLight = new Three.Vector3(-.64, .49, .67).normalize()
const sphere = () => new Three.SphereGeometry(1, 192, 128)
const globeVertices = `
  #include <common>
  #include <logdepthbuf_pars_vertex>
  varying vec3 surface;
  void main() {
    surface = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    #include <logdepthbuf_vertex>
  }`
const vector = (values: readonly [number, number, number]) => new Three.Vector3(...values).divideScalar(units)

/** Preview bodies without published relief. */
function globe(object: VisibleObject) {
  const moon = object.kind === 'moon'
  return new Three.ShaderMaterial({
    uniforms: {
      deep: { value: new Three.Color(moon ? '#403c37' : '#123947') },
      stone: { value: new Three.Color(moon ? '#aaa18d' : '#957652') },
      light: { value: new Three.Color(moon ? '#dfcfb2' : '#b9c4af') },
      sun: { value: defaultLight.clone() },
    },
    vertexShader: globeVertices,
    fragmentShader: `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      varying vec3 surface;
      uniform vec3 deep, stone, light, sun;
      float hash(vec3 p) { return fract(sin(dot(p,vec3(127.1,311.7,74.7)))*43758.5453); }
      float noise(vec3 p) {
        vec3 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
        return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
                   mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);
      }
      void main() {
        #include <logdepthbuf_fragment>
        vec3 n=normalize(surface);
        float terrain=.62*noise(n*4.5)+.23*noise(n*13.0)+.10*noise(n*39.0)+.05*noise(n*115.0);
        vec3 color=mix(deep,stone,smoothstep(.46,.56,terrain));
        float frost=smoothstep(.58,.77,terrain + .18*pow(abs(n.y),8.0));
        color=mix(color,light,frost*.86);
        float daylight=max(0.0,dot(n,sun));
        gl_FragColor=vec4(color*(.12+1.15*daylight),1.0);
        #include <colorspace_fragment>
      }`,
  })
}

/** The published ridges in the shared surface pigments. Their slopes are exaggerated, because real ones are too gentle to see. */
function ridgedGlobe({ frequency, phase }: NonNullable<VisibleObject['ridges']>) {
  const { color, accent } = bodyPalette('planet')
  return new Three.ShaderMaterial({
    uniforms: {
      low: { value: new Three.Vector3(...color) }, high: { value: new Three.Vector3(...accent) },
      sun: { value: defaultLight.clone() }, frequency: { value: frequency }, phase: { value: phase },
    },
    vertexShader: globeVertices,
    fragmentShader: `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      varying vec3 surface;
      uniform vec3 low, high, sun;
      uniform float frequency, phase;
      void main() {
        #include <logdepthbuf_fragment>
        vec3 n=normalize(surface);
        float ridge=fract((n.x+.5*n.z)*frequency+phase);
        float height=1.0-abs(2.0*ridge-1.0);
        vec3 slope=vec3(1.0,0.0,.5)*(ridge<.5?1.0:-1.0);
        vec3 leaning=normalize(n-.1*(slope-n*dot(slope,n)));
        float daylight=max(0.0,dot(leaning,sun))*smoothstep(-.05,.05,dot(n,sun));
        gl_FragColor=vec4(mix(low,high,height)*(.1+1.1*daylight),1.0);
        #include <colorspace_fragment>
      }`,
  })
}

/** The outline of the overhead Scout, 13 by 5.2 metres, in units of its 8 metre radius. Bow along -Z, roof along +Y. */
function scoutHull() {
  const outline = new Three.Shape([[-1.5, 6], [-2.6, 4.6], [-2.6, -2.6], [-1.2, -6.2], [1.2, -6.2], [2.6, -2.6], [2.6, 4.6], [1.5, 6]]
    .map(([x, z]) => new Three.Vector2(x, -z!)))
  const hull = new Three.ExtrudeGeometry(outline, { depth: 1.6, bevelThickness: .5, bevelSize: .4, bevelOffset: -.4, bevelSegments: 1 })
  // The outline was drawn upright. Its bow falls to -Z and its skids stand on the ground.
  return hull.rotateX(-Math.PI / 2).translate(0, .5, 0).scale(1 / 8, 1 / 8, 1 / 8)
}

/** A station in units of its radius: a square hall with a collar around each of its four ports. */
function stationHull() {
  const box = (width: number, height: number, depth: number, x = 0, y = 0, z = 0) =>
    new Three.BoxGeometry(width, height, depth).translate(x, y, z)
  // Finer parts would flicker, because the depth of this wide view is coarse up close.
  const parts = [box(1.24, .4, 1.24), ...[-.66, .66].flatMap(at => [box(.36, .26, .09, 0, 0, at), box(.09, .26, .36, at)])].map(part => part.toNonIndexed())
  const joined = new Three.BufferGeometry()
  for (const name of ['position', 'normal']) {
    joined.setAttribute(name, new Three.Float32BufferAttribute(parts.flatMap(part => [...part.getAttribute(name).array]), 3))
  }
  for (const part of parts) part.dispose()
  return joined
}

function turned({ ahead, up }: NonNullable<VisibleObject['attitude']>) {
  const back = new Three.Vector3(...ahead).negate(), roof = new Three.Vector3(...up)
  return new Three.Quaternion().setFromRotationMatrix(new Three.Matrix4().makeBasis(roof.clone().cross(back), roof, back))
}

export interface Marker { id: string; label: string; left: number; top: number }

export function createScene(canvas: HTMLCanvasElement) {
  const renderer = new Three.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true })
  renderer.setClearColor('#070d16')
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio))
  const scene = new Three.Scene()
  const camera = new Three.PerspectiveCamera(49, 1, 0.000001, 400_000)
  const geometry = sphere()
  const hull = scoutHull(), hall = stationHull()
  const sunlight = new Three.DirectionalLight('#fff4e0', 2.6)
  scene.add(sunlight, new Three.AmbientLight('#8fb3c4', 1.6))
  const meshes = new Map<string, Three.Mesh<Three.BufferGeometry, Three.Material>>()
  const ray = new Three.Raycaster()
  const lines = new Three.Group()
  scene.add(lines)
  let previousTrails: readonly Trajectory[] | undefined
  let currentWorld: VisibleWorld | undefined

  const sphereHit = (direction: Three.Ray, object: VisibleObject) =>
    direction.intersectSphere(new Three.Sphere(vector(object.positionM), object.radiusM / units), new Three.Vector3())

  const nearest = (direction: Three.Ray, world: VisibleWorld) => {
    let result: { object: VisibleObject; point: Three.Vector3; distance: number } | undefined
    for (const object of visibleObjects(world)) {
      const point = sphereHit(direction, object)
      if (!point) continue
      const distance = direction.origin.distanceTo(point)
      if (!result || distance < result.distance) result = { object, point, distance }
    }
    return result
  }

  function setTrails(trails: readonly Trajectory[]) {
    if (previousTrails === trails) return
    previousTrails = trails
    for (const item of [...lines.children] as Three.Line[]) {
      lines.remove(item)
      item.geometry.dispose()
      const material = item.material as Three.Material
      material.dispose()
    }
    for (const trail of trails) {
      if (trail.positionsM.length < 2) continue
      const path = new Three.BufferGeometry().setFromPoints(trail.positionsM.map(vector))
      const color = trailColors[trail.kind]
      const line = new Three.Line(path, trail.kind === 'after' ? new Three.LineDashedMaterial({ color, dashSize: .12, gapSize: .1 }) : new Three.LineBasicMaterial({ color }))
      lines.add(trail.kind === 'after' ? line.computeLineDistances() : line)
    }
  }

  function material(object: VisibleObject): Three.Material {
    if (object.attitude) return new Three.MeshLambertMaterial({ color: object.wreck ? '#4a4036' : object.station ? '#a9b4b8' : '#cfc7b2', flatShading: true })
    if (object.kind === 'ship') return new Three.MeshBasicMaterial({ color: '#8adcea' })
    if (object.kind === 'star') return new Three.MeshBasicMaterial({ color: new Three.Color(...bodyPalette('star').color) })
    return object.ridges ? ridgedGlobe(object.ridges) : globe(object)
  }

  /** A contact keeps its ID when the scanner learns what it is, or when a ship becomes a wreck. */
  const look = ({ attitude, wreck, station }: VisibleObject) => wreck ? 'wreck' : station ? 'station' : attitude ? 'hull' : 'body'

  /** Nothing is seen from inside a body. */
  function stayOutside(objects: readonly VisibleObject[]) {
    for (const object of objects) {
      if (object.kind === 'ship') continue
      const centre = vector(object.positionM), least = (object.radiusM + 3) / units
      const outward = camera.position.clone().sub(centre)
      if (outward.length() < least) camera.position.copy(centre).add(outward.setLength(least))
    }
  }

  const project = (position: Three.Vector3) => {
    const p = position.clone().project(camera)
    if (p.z < -1 || p.z > 1 || Math.abs(p.x) >= .96 || Math.abs(p.y) >= .9) return undefined
    return { left: (p.x + 1) * 50, top: (1 - p.y) * 50 }
  }

  const outwardRay = (heading: Three.Vector3) => new Three.Ray(camera.position, heading.clone().sub(camera.position).normalize())

  function selectedPoint(direction: Three.Ray, bodyId: string): SiteSelection | undefined {
    if (!currentWorld || !meshes.get(bodyId)?.visible) return undefined
    const hit = nearest(direction, currentWorld)
    if (hit?.object.id !== bodyId) return undefined
    const normal = hit.point.sub(vector(hit.object.positionM)).normalize()
    return selectSite(hit.object, normal.toArray())
  }

  const screenRay = (x: number, y: number) => {
    const box = canvas.getBoundingClientRect()
    ray.setFromCamera(new Three.Vector2((x - box.left) / box.width * 2 - 1, 1 - (y - box.top) / box.height * 2), camera)
    return ray.ray
  }

  // A deterministic decorative star field carries no catalog data.
  const stars: number[] = []
  let seed = 1081
  const sample = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
  for (let i = 0; i < 1100; i++) {
    const z = sample() * 2 - 1, heading = sample() * Math.PI * 2
    const r = Math.sqrt(1 - z * z) * 180_000
    stars.push(Math.cos(heading) * r, Math.sin(heading) * r, z * 180_000)
  }
  const starsGeometry = new Three.BufferGeometry().setAttribute('position', new Three.Float32BufferAttribute(stars, 3))
  const starsMaterial = new Three.PointsMaterial({ color: '#a4bdd3', size: 1.35, sizeAttenuation: false, opacity: 0.62, transparent: true })
  scene.add(new Three.Points(starsGeometry, starsMaterial))

  return {
    draw(world: VisibleWorld, view: ViewState, site: SiteSelection | undefined, trails: readonly Trajectory[]) {
      currentWorld = world
      setTrails(trails)
      const objects = visibleObjects(world)
      const focus = visibleObject(world, view.focusedId) ?? world.ship
      const focusCenter = vector(focus.positionM)
      const cameraOffset = new Three.Vector3(
        Math.sin(view.yaw) * Math.cos(view.pitch), Math.sin(view.pitch), Math.cos(view.yaw) * Math.cos(view.pitch),
      ).multiplyScalar(Math.exp(view.logDistance) / units)
      camera.position.copy(focusCenter).add(cameraOffset)
      stayOutside(objects)
      camera.lookAt(focusCenter)
      camera.updateMatrixWorld()
      const right = new Three.Vector3().setFromMatrixColumn(camera.matrixWorld, 0)
      const up = new Three.Vector3().setFromMatrixColumn(camera.matrixWorld, 1)
      camera.position.addScaledVector(right, view.pan[0] / units).addScaledVector(up, view.pan[1] / units)
      stayOutside(objects)
      const { clientWidth: width, clientHeight: height } = canvas
      if (!width || !height) return { markers: [], site: undefined, physicalIds: [] }
      camera.aspect = width / height
      camera.near = Math.max(0.000001, cameraOffset.length() / 5000)
      camera.updateProjectionMatrix()
      camera.updateMatrixWorld()
      for (const [id, mesh] of meshes) {
        if (!objects.some(item => item.id === id && look(item) === mesh.userData.look)) {
          mesh.material.dispose()
          scene.remove(mesh)
          meshes.delete(id)
        }
      }
      const sun = objects.find(({ kind }) => kind === 'star')
      for (const object of objects) {
        let mesh = meshes.get(object.id)
        if (!mesh) {
          mesh = new Three.Mesh(object.station ? hall : object.attitude ? hull : geometry, material(object))
          mesh.userData.id = object.id
          mesh.userData.look = look(object)
          meshes.set(object.id, mesh)
          scene.add(mesh)
        }
        mesh.position.copy(vector(object.positionM))
        mesh.scale.setScalar(object.radiusM / units)
        if (object.attitude) mesh.quaternion.copy(turned(object.attitude))
        const light = sun ? vector(sun.positionM).sub(mesh.position).normalize() : defaultLight
        if (mesh.material instanceof Three.ShaderMaterial) mesh.material.uniforms.sun!.value.copy(light)
        if (object.id === world.ship.id) sunlight.position.copy(light)
        const distance = camera.position.distanceTo(mesh.position)
        mesh.visible = object.kind === 'star' || mesh.scale.x * height / (2 * Math.tan(Three.MathUtils.degToRad(camera.fov) / 2) * distance) >= 12
      }
      renderer.setSize(width, height, false)
      renderer.render(scene, camera)
      const inFront = objects.flatMap((object): (Marker & { object: VisibleObject })[] => {
        const position = vector(object.positionM)
        const projected = project(position)
        if (!projected) return []
        const foreground = nearest(outwardRay(position), world)
        if (foreground && foreground.object.id !== object.id) return []
        return [{ id: object.id, label: object.label, ...projected, object }]
      })
      // Of labels that would write over each other, only one stays: the selected object, then the own ship, then planets, stars and stations.
      const markers: Marker[] = []
      const rank = ({ object }: { object: VisibleObject }) => object.id === view.selectedId ? 0 : object.id === world.ship.id ? 1 : object.kind !== 'ship' ? 2 : 3
      for (const { object: _, ...marker } of [...inFront].sort((a, b) => rank(a) - rank(b))) {
        if (!markers.some(({ left, top }) =>
          Math.abs(left - marker.left) / 100 * width < 150 && Math.abs(top - marker.top) / 100 * height < 18)) markers.push(marker)
      }
      const body = siteBody(world, site)
      let marker
      if (body && site && meshes.get(body.id)?.visible) {
        const center = vector(body.positionM)
        const normal = new Three.Vector3(...siteDirection(body, site))
        const position = center.clone().addScaledVector(normal, body.radiusM / units)
        const towardCamera = camera.position.clone().sub(position)
        const foreground = nearest(outwardRay(position), world)
        if (normal.dot(towardCamera) > 0 && (!foreground || foreground.object.id === body.id)) marker = project(position)
      }
      return { markers, site: marker, physicalIds: objects.filter(object => meshes.get(object.id)?.visible).map(object => object.id) }
    },
    pick(clientX: number, clientY: number): string | undefined {
      const hit = currentWorld && nearest(screenRay(clientX, clientY), currentWorld)
      return hit && meshes.get(hit.object.id)?.visible ? hit.object.id : undefined
    },
    pickSite(clientX: number, clientY: number, bodyId: string) {
      return selectedPoint(screenRay(clientX, clientY), bodyId)
    },
    facingSite(bodyId: string) {
      const body = currentWorld && visibleObject(currentWorld, bodyId)
      return body && selectedPoint(outwardRay(vector(body.positionM)), bodyId)
    },
    dispose() {
      setTrails([])
      for (const mesh of meshes.values()) mesh.material.dispose()
      geometry.dispose()
      hull.dispose()
      hall.dispose()
      starsGeometry.dispose()
      starsMaterial.dispose()
      renderer.dispose()
      // A development remount uses the same canvas again.
      queueMicrotask(() => { if (!canvas.isConnected) renderer.forceContextLoss() })
    },
  }
}
