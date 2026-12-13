import * as Three from 'three'
import { selectSite, siteBody, siteDirection, type SiteSelection, type Trajectory } from './navigation.ts'
import { visibleObject, visibleObjects, type VisibleObject, type VisibleWorld, type ViewState } from './model.ts'

const units = 1e6
const sphere = () => new Three.SphereGeometry(1, 72, 48)
const vector = (values: readonly [number, number, number]) => new Three.Vector3(...values).divideScalar(units)

function globe(object: VisibleObject) {
  const moon = object.kind === 'moon'
  return new Three.ShaderMaterial({
    uniforms: {
      deep: { value: new Three.Color(moon ? '#403c37' : '#123947') },
      stone: { value: new Three.Color(moon ? '#aaa18d' : '#957652') },
      light: { value: new Three.Color(moon ? '#dfcfb2' : '#b9c4af') },
    },
    vertexShader: `
      varying vec3 surface;
      void main() {
        surface = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      varying vec3 surface;
      uniform vec3 deep, stone, light;
      float hash(vec3 p) { return fract(sin(dot(p,vec3(127.1,311.7,74.7)))*43758.5453); }
      float noise(vec3 p) {
        vec3 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
        return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
                   mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);
      }
      void main() {
        vec3 n=normalize(surface);
        float terrain=.62*noise(n*4.5)+.23*noise(n*13.0)+.10*noise(n*39.0)+.05*noise(n*115.0);
        vec3 color=mix(deep,stone,smoothstep(.46,.56,terrain));
        float frost=smoothstep(.58,.77,terrain + .18*pow(abs(n.y),8.0));
        color=mix(color,light,frost*.86);
        float daylight=max(0.0,dot(n,normalize(vec3(-.64,.49,.67))));
        gl_FragColor=vec4(color*(.12+1.15*daylight),1.0);
        #include <colorspace_fragment>
      }`,
  })
}

export interface Marker { id: string; label: string; left: number; top: number }

export function createScene(canvas: HTMLCanvasElement) {
  const renderer = new Three.WebGLRenderer({ canvas, antialias: true })
  renderer.setClearColor('#070d16')
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio))
  const scene = new Three.Scene()
  const camera = new Three.PerspectiveCamera(49, 1, 0.000001, 400_000)
  const geometry = sphere()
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
      const material = new Three.LineBasicMaterial({ color: trail.kind === 'ship' ? '#78e9fa' : '#e8bc7e' })
      lines.add(new Three.Line(path, material))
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
      camera.lookAt(focusCenter)
      camera.updateMatrixWorld()
      const right = new Three.Vector3().setFromMatrixColumn(camera.matrixWorld, 0)
      const up = new Three.Vector3().setFromMatrixColumn(camera.matrixWorld, 1)
      camera.position.addScaledVector(right, view.pan[0] / units).addScaledVector(up, view.pan[1] / units)
      const { clientWidth: width, clientHeight: height } = canvas
      if (!width || !height) return { markers: [], site: undefined, physicalIds: [] }
      camera.aspect = width / height
      camera.near = Math.max(0.000001, cameraOffset.length() / 5000)
      camera.updateProjectionMatrix()
      camera.updateMatrixWorld()
      for (const [id, mesh] of meshes) {
        if (!objects.some(item => item.id === id)) {
          mesh.material.dispose()
          scene.remove(mesh)
          meshes.delete(id)
        }
      }
      for (const object of objects) {
        let mesh = meshes.get(object.id)
        if (!mesh) {
          const material = object.kind === 'ship' ? new Three.MeshBasicMaterial({ color: '#8adcea' }) : globe(object)
          mesh = new Three.Mesh(geometry, material)
          mesh.userData.id = object.id
          meshes.set(object.id, mesh)
          scene.add(mesh)
        }
        mesh.position.copy(vector(object.positionM))
        mesh.scale.setScalar(object.radiusM / units)
        const distance = camera.position.distanceTo(mesh.position)
        mesh.visible = mesh.scale.x * height / (2 * Math.tan(Three.MathUtils.degToRad(camera.fov) / 2) * distance) >= 12
      }
      renderer.setSize(width, height, false)
      renderer.render(scene, camera)
      const markers = objects.flatMap((object): Marker[] => {
        const position = vector(object.positionM)
        const projected = project(position)
        if (!projected) return []
        const foreground = nearest(outwardRay(position), world)
        if (foreground && foreground.object.id !== object.id) return []
        return [{ id: object.id, label: object.label, ...projected }]
      })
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
      starsGeometry.dispose()
      starsMaterial.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
    },
  }
}
