import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { buildCarMesh } from './carMesh';
import type { CarBuild } from './catalog';

export class CarShowroom {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private carGroup: THREE.Group | null = null;
  private rafId = 0;
  private angle = 0.6;
  private targetAngle = 0.6;
  private dragging = false;
  private lastX = 0;
  private disposed = false;

  constructor(container: HTMLElement) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(container.clientWidth || 800, container.clientHeight || 500);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x9fd0f5);
    this.scene.fog = new THREE.Fog(0xcfe8fb, 18, 85);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

    this.camera = new THREE.PerspectiveCamera(42, (container.clientWidth || 800) / (container.clientHeight || 500), 0.1, 160);

    // Sunlit daytime paddock lighting
    const hemi = new THREE.HemisphereLight(0xcfe8ff, 0x7b8c6b, 1.05);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff4dd, 2.2);
    sun.position.set(14, 18, 10);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.near = 2;
    sun.shadow.camera.far = 50;
    const d = 10;
    sun.shadow.camera.left = -d;
    sun.shadow.camera.right = d;
    sun.shadow.camera.top = d;
    sun.shadow.camera.bottom = -d;
    this.scene.add(sun);

    // Paddock asphalt turntable platform
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(160, 160),
      new THREE.MeshStandardMaterial({ color: 0x627c53, roughness: 0.95 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.18;
    ground.receiveShadow = true;
    this.scene.add(ground);

    const pad = new THREE.Mesh(
      new THREE.CylinderGeometry(4.6, 5.0, 0.22, 48),
      new THREE.MeshStandardMaterial({ color: 0x333942, roughness: 0.55, metalness: 0.25 })
    );
    pad.position.y = -0.09;
    pad.receiveShadow = true;
    this.scene.add(pad);

    const rim = new THREE.Mesh(
      new THREE.TorusGeometry(4.6, 0.06, 8, 64),
      new THREE.MeshBasicMaterial({ color: 0xf97316 })
    );
    rim.rotation.x = Math.PI / 2;
    rim.position.y = 0.02;
    this.scene.add(rim);

    // Distant pine hills backdrop
    const hillMat = new THREE.MeshStandardMaterial({ color: 0x4b7043, roughness: 0.95, flatShading: true });
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const hill = new THREE.Mesh(new THREE.ConeGeometry(16 + Math.random() * 10, 14 + Math.random() * 12, 7), hillMat);
      hill.position.set(Math.cos(a) * 44, 4, Math.sin(a) * 44);
      this.scene.add(hill);
    }

    const dom = this.renderer.domElement;
    dom.addEventListener('pointerdown', this.onDown);
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
    window.addEventListener('resize', this.onResize);

    this.animate();
  }

  private onDown = (e: PointerEvent) => {
    this.dragging = true;
    this.lastX = e.clientX;
  };

  private onMove = (e: PointerEvent) => {
    if (!this.dragging) return;
    const dx = e.clientX - this.lastX;
    this.lastX = e.clientX;
    this.targetAngle -= dx * 0.008;
  };

  private onUp = () => {
    this.dragging = false;
  };

  public onResize = () => {
    if (this.disposed) return;
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  public setCar(car: CarBuild): void {
    if (this.carGroup) {
      this.scene.remove(this.carGroup);
    }
    const rig = buildCarMesh(car);
    this.carGroup = rig.root;
    this.scene.add(this.carGroup);
  }

  public setVisible(visible: boolean): void {
    this.renderer.domElement.style.display = visible ? 'block' : 'none';
    if (visible) this.onResize();
  }

  private animate = () => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.animate);
    if (!this.dragging) {
      this.targetAngle += 0.0032;
    }
    this.angle += (this.targetAngle - this.angle) * 0.08;
    const dist = 7.4;
    this.camera.position.set(Math.sin(this.angle) * dist, 2.35, Math.cos(this.angle) * dist);
    this.camera.lookAt(0, 0.72, 0);
    this.renderer.render(this.scene, this.camera);
  };

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    const dom = this.renderer.domElement;
    dom.removeEventListener('pointerdown', this.onDown);
    window.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerup', this.onUp);
    window.removeEventListener('resize', this.onResize);
    this.renderer.dispose();
    dom.remove();
  }
}
