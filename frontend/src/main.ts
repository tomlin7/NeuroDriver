import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RapierPhysics } from 'three/addons/physics/RapierPhysics.js';
import { RapierHelper } from 'three/addons/helpers/RapierHelper.js';
import Stats from 'three/addons/libs/stats.module.js';

let camera, scene, renderer, stats;
let physics, physicsHelper, controls;
let car, chassis, wheels, movement, vehicleController;

init();

async function init() {
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0xbfd1e5);

    camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 2000);
    camera.position.set(0, 4, 10);

    const ambient = new THREE.HemisphereLight(0x555555, 0xFFFFFF, 1.0);
    scene.add(ambient);

    const light = new THREE.DirectionalLight(0xffffff, 4);
    light.position.set(0, 12.5, 12.5);
    light.castShadow = true;
    light.shadow.radius = 3;
    light.shadow.mapSize.width = 2048;
    light.shadow.mapSize.height = 2048;

    const size = 40;
    light.shadow.camera.left = -size;
    light.shadow.camera.bottom = -size;
    light.shadow.camera.right = size;
    light.shadow.camera.top = size;
    light.shadow.camera.near = 1;
    light.shadow.camera.far = 50;
    scene.add(light);

    renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.shadowMap.enabled = true;
    document.body.appendChild(renderer.domElement);
    renderer.setAnimationLoop(animate);

    controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 2, 0);
    controls.update();

    const geometry = new THREE.BoxGeometry(100, 0.5, 100);
    const material = new THREE.MeshStandardMaterial({ color: 0xFFFFFF });
    const ground = new THREE.Mesh(geometry, material);
    ground.receiveShadow = true;
    ground.position.set(0, -0.25, 0);
    ground.userData.physics = { mass: 0 };
    scene.add(ground);

    // Road Surfacing (Asphalt)
    const roadWidth = 24;
    const roadLength = 100;
    const asphaltGeo = new THREE.PlaneGeometry(roadWidth, roadLength);
    const asphaltMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1a }); // Dark asphalt
    const asphalt = new THREE.Mesh(asphaltGeo, asphaltMat);
    asphalt.rotation.x = -Math.PI / 2;
    asphalt.position.y = 0.01; // Slightly above ground to prevent Z-fighting
    asphalt.receiveShadow = true;
    scene.add(asphalt);

    // Lane Markings helper
    const createLine = (w, l, x, z, color = 0xffffff) => {
        const geo = new THREE.PlaneGeometry(w, l);
        const mat = new THREE.MeshStandardMaterial({ color });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.rotation.x = -Math.PI / 2;
        mesh.position.set(x, 0.02, z);
        scene.add(mesh);
    };

    // Dashed Marking Loop
    for (let i = -50; i < 50; i += 10) {
        createLine(0.2, 5, 0, i + 5);      // Center Line
        createLine(0.1, 4, -4, i + 5, 0x888888); // Left lane separator
        createLine(0.1, 4, 4, i + 5, 0x888888);  // Right lane separator
    }

    // Side Solid Lines (Demarcating 4 lanes of 4m each = 16m total)
    // Road is 24m wide, so 12m each side. 
    // Lanes end at +/- 8m. Shoulders are from 8m to 12m.
    createLine(0.3, roadLength, -8, 0); // Outer Left marker
    createLine(0.3, roadLength, 8, 0);  // Outer Right marker

    // Edge markings (Road Boundaries)
    createLine(0.4, roadLength, -roadWidth / 2 + 0.1, 0, 0x444444); // Far Left Edge
    createLine(0.4, roadLength, roadWidth / 2 - 0.1, 0, 0x444444);  // Far Right Edge

    new THREE.TextureLoader().load('https://raw.githubusercontent.com/mrdoob/three.js/master/examples/textures/grid.png', function (texture) {
        texture.wrapS = THREE.RepeatWrapping;
        texture.wrapT = THREE.RepeatWrapping;
        texture.repeat.set(80, 80);
        ground.material.map = texture;
        ground.material.needsUpdate = true;
    });

    stats = new Stats();
    document.body.appendChild(stats.dom);

    await initPhysics();
    onWindowResize();

    movement = {
        forward: 0,
        right: 0,
        brake: 0,
        reset: false,
        accelerateForce: { value: 0, min: -30, max: 30, step: 1 },
        brakeForce: { value: 0, min: 0, max: 1, step: 0.05 }
    };

    window.addEventListener('keydown', (e) => {
        if (e.key === 'w' || e.key === 'ArrowUp') movement.forward = -1;
        if (e.key === 's' || e.key === 'ArrowDown') movement.forward = 1;
        if (e.key === 'a' || e.key === 'ArrowLeft') movement.right = 1;
        if (e.key === 'd' || e.key === 'ArrowRight') movement.right = -1;
        if (e.key === 'r') movement.reset = true;
        if (e.key === ' ') movement.brake = 1;
    });

    window.addEventListener('keyup', (e) => {
        if (e.key === 'w' || e.key === 's' || e.key === 'ArrowUp' || e.key === 'ArrowDown') movement.forward = 0;
        if (e.key === 'a' || e.key === 'd' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') movement.right = 0;
        if (e.key === 'r') movement.reset = false;
        if (e.key === ' ') movement.brake = 0;
    });

    window.addEventListener('resize', onWindowResize, false);
}

async function initPhysics() {
    // RapierPhysics handles its own internal setInterval loop for world.step()
    physics = await RapierPhysics();
    physicsHelper = new RapierHelper(physics.world);
    scene.add(physicsHelper);
    physics.addScene(scene);
    createCar();
}

function createCar() {
    const geometry = new THREE.BoxGeometry(2, 1, 4);
    const material = new THREE.MeshStandardMaterial({ color: 0xFF0000 });
    car = new THREE.Mesh(geometry, material);
    car.castShadow = true;
    scene.add(car);
    car.position.y = 1;

    // addMesh registers the mesh for the internal sync loop in RapierPhysics
    physics.addMesh(car, 10, 0.8);
    chassis = car.userData.physics.body;
    vehicleController = physics.world.createVehicleController(chassis);

    wheels = [];
    addWheel(0, { x: -1, y: 0, z: -1.5 });
    addWheel(1, { x: 1, y: 0, z: -1.5 });
    addWheel(2, { x: -1, y: 0, z: 1.5 });
    addWheel(3, { x: 1, y: 0, z: 1.5 });

    vehicleController.setWheelSteering(0, Math.PI / 4);
    vehicleController.setWheelSteering(1, Math.PI / 4);
}

function addWheel(index, pos) {
    const wheelRadius = 0.3;
    const wheelWidth = 0.4;
    const suspensionRestLength = 0.8;
    const wheelDirection = { x: 0, y: -1, z: 0 };
    const wheelAxle = { x: -1, y: 0, z: 0 };

    vehicleController.addWheel(pos, wheelDirection, wheelAxle, suspensionRestLength, wheelRadius);
    vehicleController.setWheelSuspensionStiffness(index, 24.0);
    vehicleController.setWheelFrictionSlip(index, 1000.0);
    vehicleController.setWheelSteering(index, pos.z < 0);

    const geometry = new THREE.CylinderGeometry(wheelRadius, wheelRadius, wheelWidth, 16);
    geometry.rotateZ(Math.PI * 0.5);
    const material = new THREE.MeshStandardMaterial({ color: 0x000000 });
    const wheel = new THREE.Mesh(geometry, material);
    wheel.castShadow = true;
    wheel.position.copy(pos);
    wheels.push(wheel);
    car.add(wheel);
}

function updateWheels() {
    if (vehicleController === undefined) return;
    const wheelSteeringQuat = new THREE.Quaternion();
    const wheelRotationQuat = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);

    wheels.forEach((wheel, index) => {
        const rawAxle = vehicleController.wheelAxleCs(index);
        if (!rawAxle) return;
        const wheelAxleCs = new THREE.Vector3(rawAxle.x, rawAxle.y, rawAxle.z);

        const rawConnection = vehicleController.wheelChassisConnectionPointCs(index);
        const connection = rawConnection?.y || 0;
        const suspension = vehicleController.wheelSuspensionLength(index) || 0;
        const steering = vehicleController.wheelSteering(index) || 0;
        const rotationRad = vehicleController.wheelRotation(index) || 0;

        wheel.position.y = connection - suspension;
        wheelSteeringQuat.setFromAxisAngle(up, steering);
        wheelRotationQuat.setFromAxisAngle(wheelAxleCs, rotationRad);
        wheel.quaternion.multiplyQuaternions(wheelSteeringQuat, wheelRotationQuat);
    });
}

function updateCarControl() {
    if (movement.reset) {
        chassis.setTranslation({ x: 0, y: 1, z: 0 }, true);
        chassis.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
        chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
        chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);
        movement.accelerateForce.value = 0;
        movement.brakeForce.value = 0;
        return;
    }

    let accelerateForce = 0;
    if (movement.forward < 0) {
        accelerateForce = movement.accelerateForce.value - movement.accelerateForce.step;
        if (accelerateForce < movement.accelerateForce.min) accelerateForce = movement.accelerateForce.min;
    } else if (movement.forward > 0) {
        accelerateForce = movement.accelerateForce.value + movement.accelerateForce.step;
        if (accelerateForce > movement.accelerateForce.max) accelerateForce = movement.accelerateForce.max;
    } else {
        if (chassis.isSleeping()) chassis.wakeUp();
    }
    movement.accelerateForce.value = accelerateForce;

    let brakeForce = 0;
    if (movement.brake > 0) {
        brakeForce = movement.brakeForce.value + movement.brakeForce.step;
        if (brakeForce > movement.brakeForce.max) brakeForce = movement.brakeForce.max;
    }
    movement.brakeForce.value = brakeForce;

    const engineForce = accelerateForce;
    vehicleController.setWheelEngineForce(0, engineForce);
    vehicleController.setWheelEngineForce(1, engineForce);

    const currentSteering = vehicleController.wheelSteering(0);
    const steerDirection = movement.right;
    const steerAngle = Math.PI / 4;
    const steering = THREE.MathUtils.lerp(currentSteering, steerAngle * steerDirection, 0.25);
    vehicleController.setWheelSteering(0, steering);
    vehicleController.setWheelSteering(1, steering);

    const wheelBrake = movement.brake * brakeForce;
    vehicleController.setWheelBrake(0, wheelBrake);
    vehicleController.setWheelBrake(1, wheelBrake);
    vehicleController.setWheelBrake(2, wheelBrake);
    vehicleController.setWheelBrake(3, wheelBrake);
}

function onWindowResize() {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
}

function animate() {
    if (vehicleController) {
        updateCarControl();
        // physics.world.step() is handled internally by RapierPhysics addon at 60Hz.
        vehicleController.updateVehicle(1 / 60);
        updateWheels();
    }
    if (controls && car) {
        controls.target.copy(car.position);
        controls.update();
    }
    if (physicsHelper) physicsHelper.update();
    renderer.render(scene, camera);
    stats.update();
}
