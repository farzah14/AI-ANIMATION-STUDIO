"""Blender -b -P build_glb.py -- WORKDIR. Author in Y-up, looking toward +Z."""
import json
import os
import sys
from bisect import bisect_right
from functools import lru_cache
from math import ceil, cos, floor, sin, tau
from pathlib import Path
from random import Random

if os.environ.get('EXTRA_PY'):
    sys.path.insert(0, os.environ['EXTRA_PY'])

import bmesh
import bpy
from mathutils import Color, Matrix, Vector


work = Path(sys.argv[sys.argv.index('--') + 1]).resolve()
board = json.loads((work / 'storyboard.json').read_text(encoding='utf-8'))
scene, direction = board['scene'], board['direction']
style = direction['style']
finish = direction['material']
dusk = direction['lighting'] == 'sunset'

# Load declarative Style Pack engine config if present; fall back safely for legacy takes.
_style_cfg_path = work / 'src' / 'style-config.json'
_style_cfg = json.loads(_style_cfg_path.read_text(encoding='utf-8')) if _style_cfg_path.exists() else {}
_geom_cfg = _style_cfg.get('geometry') if isinstance(_style_cfg.get('geometry'), dict) else {}
_rend_cfg = _style_cfg.get('rendering') if isinstance(_style_cfg.get('rendering'), dict) else {}


def read_terrain_config(geometry):
    style = geometry.get('terrainStyle', 'default')
    if style in ('default', 'clay-diorama'):
        return {'style': style}
    if style == 'voxel-terraced':
        grid = geometry.get('terrainGrid')
        if geometry.get('mode') != 'voxel' or not isinstance(grid, dict):
            raise ValueError('voxel-terraced requires voxel geometry and terrainGrid in style-config.json')
        return {'style': style, 'grid': grid}
    raise ValueError(f'Unknown terrainStyle in style-config.json: {style}')


terrain_config = read_terrain_config(_geom_cfg)
_default_mode = 'voxel' if style == 'voxel' else ('faceted' if style in ('lowpoly', 'paper') else 'smooth')
geom_mode = _geom_cfg.get('mode', _default_mode)
faceted = geom_mode == 'faceted'
voxel = geom_mode == 'voxel'
depth_scale = float(_geom_cfg.get('depthScale', .16 if style == 'paper' else 1))
bevel_ratio = float(_geom_cfg.get('bevelRatio', .075 if voxel else .48))
bevel_steps_cfg = int(_geom_cfg.get('bevelSteps', 1 if (faceted or voxel) else 0))
rod_sides_cfg = int(_geom_cfg.get('rodSides', 4 if voxel else (8 if faceted else 0)))
face_forward_offset = float(_geom_cfg.get('faceForwardOffset', .016 if voxel else 0))
_default_accents = {
    'cutaway': ['robot-cutaway', 'stage-cutaway-ring'],
    'miniature': ['robot-rivets'],
    'cel': ['cel-ink-visor'],
    'cinematic': ['cinematic-foreground-foliage'],
}.get(style, [])
detail_accents = set(_geom_cfg.get('detailAccents', _default_accents))
organic_sculpt = float(_geom_cfg.get('organicSculpt', 0.0)) if not (faceted or voxel) else 0.0
round_tips = bool(_geom_cfg.get('roundTips', False)) and not (faceted or voxel)
rough_override = _rend_cfg.get('materialRoughness')
metal_override = _rend_cfg.get('materialMetalness')

cream, ink, gold, blush = '#FFF4D9', '#182940', '#FFAC32', '#FF8179'
leaf, mint, pine, soil = '#82C846', '#47B875', '#24735F', '#83503F'
petals = ('#FF635E', '#FFB532', '#FF88AC', '#FFF4D9', '#A088EA')
rng = Random(42)


def xyz(point, depth=1):
    x, y, z = point
    return x, -z * depth, y


@lru_cache(None)
def material(hex_color, surface):
    rough, metal = {'clay': (.68, 0), 'satin': (.36, .08), 'matte': (.9, 0),
                    'metal': (.29, .56), 'toon': (.76, 0), 'paper': (.98, 0),
                    'glass': (.14, .06)}[surface]
    if surface == finish and surface != 'glass':
        if rough_override is not None:
            rough = float(rough_override)
        if metal_override is not None:
            metal = float(metal_override)
    rgb = Color(tuple(c / 255 for c in bytes.fromhex(hex_color[1:]))).from_srgb_to_scene_linear()
    mat = bpy.data.materials.new(hex_color + '-' + surface)
    if mat.node_tree is None:
        mat.use_nodes = True
    inputs = mat.node_tree.nodes.get('Principled BSDF').inputs
    inputs['Base Color'].default_value = (*rgb, 1)
    inputs['Roughness'].default_value = rough
    inputs['Metallic'].default_value = metal
    mat.use_backface_culling = True
    return mat


@lru_cache(None)
def primitive(shape, sides, size=(), bevel=0, taper=1, rounded=False):
    """Cache topology, not objects: each pivot gets just one multi-material mesh."""
    detail = os.environ.get('STUDIO_GEOMETRY_DETAIL', 'medium')
    if detail == 'low':
        sides = max(6, round(sides * 0.65))
    elif detail == 'high' and not faceted:
        sides = min(48, round(sides * 1.25))
    bm = bmesh.new()
    if shape == 'box':
        bmesh.ops.create_cube(bm, size=1, matrix=Matrix.Diagonal((*size, 1)))
        if bevel:
            bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel,
                            segments=sides, profile=.5, affect='EDGES')
    elif shape == 'stone':
        bmesh.ops.create_icosphere(bm, subdivisions=2, radius=1)
        if rounded:
            for v in bm.verts:
                x, y, z = v.co
                v.co *= 1 + .10 * sin(3.2 * x + 2.4 * z) * cos(3.6 * y - z) + .05 * sin(5.5 * z + 4.1 * y)
                v.co.y = max(-.58, min(.70, v.co.y + .06 * x))
        else:
            for v in bm.verts:
                x,y,z = v.co
                v.co *= 1 + .17*sin(4*x+3*z)*cos(5*y-z) + .09*sin(9*z+5*y)
                v.co.y = min(.74, v.co.y+.14*x)
    elif shape == 'ball':
        if faceted:
            bmesh.ops.create_icosphere(bm, subdivisions=2 if sides >= 16 else 1, radius=1)
            # Icospheres have poles on Z; give the Y-up silhouette its full height.
            bm.transform(Matrix.Rotation(tau/4, 4, 'X'))
        else:
            bmesh.ops.create_uvsphere(bm, u_segments=sides, v_segments=sides // 2, radius=1)
    else:
        bmesh.ops.create_cone(bm, cap_ends=True, segments=sides, radius1=1,
                              radius2=taper, depth=1)
        if rounded and detail != 'low':
            cap_edges = [e for e in bm.edges if abs(e.verts[0].co.z - e.verts[1].co.z) < 1e-4 and abs(e.verts[0].co.z) > 0.4]
            if cap_edges:
                rim_off = min(0.14, 0.35 * max(0.08, min(1.0, taper)))
                bmesh.ops.bevel(bm, geom=cap_edges, offset=rim_off, segments=2, profile=.5, affect='EDGES', clamp_overlap=True)
    bm.verts.index_update()
    vertices = tuple(v.co.copy() for v in bm.verts)
    faces = tuple(tuple(v.index for v in f.verts) for f in bm.faces)
    bm.free()
    return vertices, faces


def link(name, parent, pos, mesh=None):
    obj = bpy.data.objects.new(name, mesh)
    if obj.name != name:
        raise ValueError(f'Duplicate or invalid rig name: {name}')
    bpy.context.scene.collection.objects.link(obj)
    obj.parent = parent
    obj.location = pos
    return obj


class Part:
    def __init__(self, name, parent=None, pos=(0, 0, 0), backdrop=False):
        self.id = parent.id if parent else name
        self.depth = depth_scale if not backdrop else 1
        self.backdrop = backdrop
        self.root_y = (parent.root_y if parent else 0.0) + pos[1]
        self.node = link(name, parent.node if parent else None, xyz(pos, self.depth))
        self.points, self.faces, self.slots = [], [], {}
        self.indices, self.smooth = [], []
        self.surface = 'matte' if backdrop and finish == 'metal' else finish
        parts.append(self)

    def pivot(self, suffix, pos):
        return Part(self.id + '_' + suffix, self, pos)

    def add(self, geo, pos, color, transform=None, smooth=False, surface=None, sculpt=False):
        vertices, faces = geo
        base = len(self.points)
        offset = Vector(pos)
        eff_surface = surface or self.surface
        do_sculpt = (
            sculpt
            and organic_sculpt > 0
            and not self.backdrop
            and eff_surface not in ('glass', 'metal')
            and not self.node.name.endswith('_Eyes')
        )
        for v in vertices:
            local = transform @ v if transform else v.copy()
            if do_sculpt:
                # Subtle symmetric-safe hand-molded clay contour irregularity, zeroed near sole contact.
                wx, wy, wz = offset.x + local.x, offset.y + local.y, offset.z + local.z
                sole_guard = min(1.0, max(0.0, (self.root_y + wy - 0.03) / 0.09))
                wave = (
                    0.55 * sin(abs(wx) * 7.3 + wy * 5.9 + wz * 6.4)
                    + 0.45 * cos(abs(wx) * 11.1 - wy * 8.7 + wz * 9.3)
                )
                local *= 1.0 + organic_sculpt * wave * sole_guard
            self.points.append(xyz(offset + local, self.depth))
        self.faces.extend(tuple(base + i for i in f) for f in faces)
        slot = self.slots.setdefault((color, eff_surface), len(self.slots))
        self.indices.extend([slot] * len(faces))
        self.smooth.extend(smooth and len(f) <= 4 for f in faces)

    def box(self, pos, size, color, edge=.035, angle=0, surface=None):
        if round_tips and not self.backdrop and edge > 0:
            edge = max(edge, min(size) * 0.14)
        edge = min(edge, min(size) * bevel_ratio)
        steps = bevel_steps_cfg if bevel_steps_cfg > 0 else (1 if faceted or voxel else (5 if edge >= .07 else 3 if round_tips else 2))
        self.add(primitive('box', steps, size, edge), pos, color,
                 Matrix.Rotation(angle, 3, 'Z') if angle else None, steps > 1 and edge > 0, surface, sculpt=True)

    def ball(self, pos, radii, color, angle=0, surface=None):
        if isinstance(radii, (float, int)):
            radii = (radii,) * 3
        if voxel:
            self.box(pos, tuple(2 * r for r in radii), color, angle=angle, surface=surface)
            return
        r = max(radii)
        if self.backdrop:
            sides = 16 if r >= .27 else 10 if r >= .085 else 8
        else:
            sides = (28 if round_tips else 24) if r >= .27 else (20 if round_tips else 16) if r >= .085 else 12
        transform = Matrix.Diagonal(radii)
        if angle:
            transform = Matrix.Rotation(angle, 3, 'Z') @ transform
        self.add(primitive('ball', sides), pos, color, transform, not faceted, surface, sculpt=(r >= .06))

    def rod(self, a, b, radius, color, end=None, surface=None):
        a, b = Vector(a), Vector(b)
        axis = b - a
        turn = Vector((0, 0, 1)).rotation_difference(axis).to_matrix()
        sides = rod_sides_cfg if rod_sides_cfg > 0 else (4 if voxel else 8 if faceted else 24 if radius >= .1 else 12)
        taper = 1 if end is None else end / radius
        use_round = round_tips and not self.backdrop and radius >= 0.03 and axis.length >= 0.04
        shape = primitive('rod', sides, taper=taper, rounded=use_round)
        self.add(shape, (a + b) / 2, color, turn @ Matrix.Diagonal((radius, radius, axis.length)),
                 not (faceted or voxel), surface, sculpt=(radius >= 0.04))

    def bake(self):
        if not self.points:
            return
        name = '~' + self.node.name
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(self.points, [], self.faces)
        for key in self.slots:
            mesh.materials.append(material(*key))
        mesh.polygons.foreach_set('material_index', self.indices)
        mesh.polygons.foreach_set('use_smooth', self.smooth)
        mesh.update()
        link(name, self.node, (0, 0, 0), mesh)


def face(head, y, z, scale=1):
    eyes = head.pivot('Eyes', (0, y, z))
    s = scale
    for side in (-1, 1):
        x = side * .17 * s
        eyes.ball((x, 0, 0), (.064*s, .087*s, .038*s), ink, surface='glass')
        eyes.ball((x-.016*s, .033*s, .035*s), .019*s, '#FFFFFF')
        eyes.ball((x+.018*s, -.029*s, .036*s), .009*s, '#8FD9FE')
        head.ball((side*.263*s, y-.071*s, z-.009*s), (.052*s, .025*s, .019*s), blush)
        head.ball((x, y+.121*s, z-.004*s), (.044*s, .011*s, .014*s), ink, -.18*side)
    # Tiny upturned mouth, independent of the eye squash.
    for i in range(-3, 4):
        head.ball((i*.015*s, y+(-.084+.003*i*i)*s, z+.009*s), .013*s, ink)


def robot(root, color):
    # Twin treaded tyres, cream hub inserts and asymmetric rotation markers.
    for side, label in ((-1, 'L'), (1, 'R')):
        wheel = root.pivot('Wheel' + label, (side*.239, .174, 0))
        wheel.rod((-.085, 0, 0), (.085, 0, 0), .163, ink)
        for i in range(12):
            a = i*tau/12
            wheel.rod((-.075, .156*cos(a), .156*sin(a)), (.075, .156*cos(a), .156*sin(a)),
                      .018, '#3C5060')
        wheel.rod((side*.083, 0, 0), (side*.093, 0, 0), .12, cream)
        wheel.ball((side*.094, 0, 0), (.021, .073, .073), gold)
        wheel.ball((side*.097, .091, 0), .014, color)
    root.box((0, .264, 0), (.54, .146, .379), ink, .06)
    root.box((0, .497, 0), (.659, .467, .493), color, .139)
    root.box((0, .324, 0), (.645, .083, .501), cream)
    root.rod((0, .703, 0), (0, .823, 0), .15, ink)
    root.rod((0, .739, 0), (0, .783, 0), .164, gold)
    if 'robot-cutaway' in detail_accents:
        root.box((0, .511, .245), (.442, .304, .04), ink)
        for i in range(4):
            root.rod((-.155, .427+i*.057, .275), (.155, .427+i*.057, .275),
                     .021, '#24DCEA' if i < 3 else gold)
        for x in (-.17, .17):
            root.rod((x, .401, .272), (x, .627, .272), .018, cream)
    else:
        # Enamel droplet badge on the front of the tank.
        root.rod((0, .515, .236), (0, .515, .262), .121, '#147679')
        root.rod((0, .515, .261), (0, .515, .271), .102, cream)
        root.ball((0, .495, .274), (.052, .051, .015), '#25B7D9')
        root.rod((0, .50, .275), (0, .59, .275), .05, '#25B7D9', .002)
        root.ball((-.018, .498, .322), .011, cream)
    for sign, label in ((-1, 'LeftArm'), (1, 'RightArm')):
        arm = root.pivot(label, (sign*.315, .565, -.034))
        arm.ball((0, 0, 0), .084, gold)
        arm.rod((0, 0, 0), (sign*.128, -.136, .083), .047, ink)
        arm.ball((sign*.125, -.135, .084), (.093, .101, .096), cream)
        arm.ball((sign*.083, -.106, .151), .043, color)
    # Brass shower rose tipped toward camera so the perforations read in front view.
    spout = root.pivot('Spout', (.255, .47, .144))
    spout.rod((0, 0, 0), (.275, .143, .135), .071, color, .049)
    axis = Vector((.76, .52, .55)).normalized()
    tip = Vector((.275, .143, .135))
    spout.rod(tip-axis*.016, tip+axis*.115, .05, gold, .144)
    spout.rod(tip+axis*.114, tip+axis*.135, .15, cream)
    ring = axis.orthogonal().normalized()
    for i in range(8):
        a = i*tau/8
        spout.ball(tip+axis*.135+.092*(cos(a)*ring+sin(a)*axis.cross(ring)), .016, ink)
    spout.ball(tip+axis*.135, .019, ink)
    head = root.pivot('Head', (0, 1.038, 0))
    head.box((0, 0, 0), (.931, .563, .567), color, .185)
    head.box((0, -.015, .168), (.848, .486, .30), ink if 'cel-ink-visor' in detail_accents else '#126B70', .143)
    head.box((0, -.012, .189), (.805, .453, .301), cream, .144)
    for sign in (-1, 1):
        head.rod((sign*.443, 0, 0), (sign*.504, 0, 0), .132, cream)
        head.ball((sign*.503, 0, 0), (.039, .105, .105), gold)
        if 'robot-rivets' in detail_accents:
            for y in (-.16, .16):
                head.ball((sign*.321, y, .311), .018, '#BC935F')
    head.rod((-.115, .26, 0), (-.168, .437, 0), .022, ink)
    head.ball((-.115, .27, 0), (.076, .043, .076), cream)
    head.ball((-.168, .447, 0), .078, gold, surface='glass')
    head.ball((-.19, .475, .067), .017, cream)
    face(head, .003, .341)


def cloud(root, color):
    head = root.pivot('Head', (0, 0, 0))
    head.ball((0, -.16, 0), (.72, .239, .277), '#B2DCEF')
    for x, y, r in ((-.558, -.094, .272), (-.338, .021, .311), (-.056, .086, .351),
                    (.266, .048, .321), (.543, -.073, .286)):
        head.ball((x, y, 0), (r, r, .244), color)
    head.ball((0, -.079, .124), (.506, .295, .204), color)
    face(head, -.04, .313 + face_forward_offset, 1.13)


def character(root, color, person):
    skin = '#EFA979' if person else color
    for side, label in ((-1, 'LeftArm'), (1, 'RightArm')):
        root.ball((side*.14, .103, .045), (.134, .103, .169), ink)
        root.rod((side*.14, .104, 0), (side*.131, .436, 0), .094, '#4975A2' if person else color)
        arm = root.pivot(label, (side*.241, .659, 0))
        arm.rod((0, 0, 0), (side*.166, -.17, 0), .096, color, .074)
        arm.ball((side*.171, -.193, .028), .098, skin)
    root.ball((0, .552, 0), (.321, .347, .243), color)
    root.ball((0, .536, .187), (.171, .174, .07), cream)
    root.ball((0, .767, 0), (.297, .072, .271), gold)
    head = root.pivot('Head', (0, 1.122, 0))
    head.ball((0, 0, 0), (.452, .405, .383), skin)
    for side in (-1, 1):
        if person:
            head.ball((side*.417, -.028, 0), .087, skin)
            head.ball((side*.318, .18, .138), (.119, .196, .155), '#4E302B', side*.44)
        else:
            head.ball((side*.29, .353, 0), (.115, .227, .094), color, -side*.26)
            head.ball((side*.29, .353, .059), (.071, .153, .049), blush, -side*.26)
    if person:
        head.ball((0, .217, -.051), (.468, .259, .402), '#4E302B')
        head.ball((-.125, .257, .273), (.263, .113, .113), '#4E302B', .23)
    else:
        head.ball((0, -.038, .245), (.372, .269, .155), cream)
    front = .383 if person else .4
    face(head, -.039, front - .022 + (face_forward_offset if face_forward_offset else 0) + (.006 if voxel else 0))


def flower(p, x, y, z, s, color):
    p.rod((x, y, z), (x, y+.68*s, z), .027*s, pine)
    for side in (-1, 1):
        p.ball((x+side*.112*s, y+(.289+.06*side)*s, z), (.159*s, .066*s, .063*s),
               mint if side < 0 else leaf, .58*side)
    for i in range(6):
        a = i*tau/6
        p.ball((x+.161*cos(a)*s, y+(.682+.161*sin(a))*s, z),
               (.137*s, .099*s, .074*s), color, a)
    p.ball((x, y+.682*s, z+.068*s), (.119*s, .119*s, .066*s), gold if color != gold else cream)


def tree(p, x, z, s, color):
    p.rod((x, 0, z), (x, 1.57*s, z), .149*s, soil, .082*s)
    for side in (-1, 1):
        p.rod((x, .756*s, z), (x+side*.428*s, 1.344*s, z), .079*s, soil, .033*s)
    for dx, y, dz, r, c in ((-.413, 1.58, 0, .547, color), (.401, 1.72, .011, .606, mint),
                             (.029, 2.03, -.063, .687, color), (.097, 1.557, .317, .493, leaf)):
        p.ball((x+dx*s, y*s, z+dz*s), (r*s, r*1.107*s, r*s), c)
    for dx, y, dz in ((-.556, 1.64, .517), (.474, 1.835, .587), (.057, 1.38, .782), (-.17, 2.255, .551)):
        p.ball((x+dx*s, y*s, z+dz*s), .092*s, '#FF8850')


def assemble(root, spec):
    pivots = {'Root': root}
    for part in scene['models'][spec['model']]['parts']:
        name = part['name']
        if name != 'Root':
            pivots[name] = pivots[part['parent']].pivot(name, part['at'])
        node = pivots[name]
        draw_shapes(node, spec, part['shapes'])


def _hex_luma(hex_color):
    r, g, b = (c / 255 for c in bytes.fromhex(hex_color[1:]))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def _is_specular_glint(shape, spec):
    if shape['type'] != 'ball':
        return False
    sz = shape['size']
    col = spec['color'] if shape['color'] == 'main' else shape['color']
    return max(sz) <= 0.08 and min(sz) <= 0.025 and _hex_luma(col) >= 0.88


def _infer_shape_surface(node, shape, color, sibling_shapes, spec):
    explicit = shape.get('surface')
    if explicit:
        return explicit
    # Structural role: eyes pivot shapes read as glossy bead/glass eyes with clean catchlights.
    if node.node.name.endswith('_Eyes'):
        return 'glass'
    # Tiny bright specular glint domes (e.g. lens/window reflection highlights) stay glossy glass.
    if _is_specular_glint(shape, spec):
        return 'glass'
    # Flattened dome immediately behind a specular glint on the same part reads as a glass lens/window.
    if shape['type'] == 'ball':
        sx, sy, sz = shape['size']
        if sz < min(sx, sy) * 0.65:
            ax, ay, az = shape['at']
            for other in sibling_shapes:
                if other is shape or not _is_specular_glint(other, spec):
                    continue
                ox, oy, oz = other['at']
                if abs(ox - ax) <= sx * 0.85 and abs(oy - ay) <= sy * 0.85 and 0 < (oz - az) <= sz * 1.6:
                    return 'glass'
    return None


def draw_shapes(node, spec, shapes):
    for shape in shapes:
        color = spec['color'] if shape['color'] == 'main' else shape['color']
        surf = _infer_shape_surface(node, shape, color, shapes, spec)
        for sign in (1, -1) if shape.get('mirror') else (1,):
            x, y, z = shape['at']
            pos = (x*sign, y, z)
            angle = sign * shape.get('angle', 0) * tau / 360
            if shape['type'] == 'stone' and not voxel:
                turn = Matrix.Rotation(angle, 3, 'Z') @ Matrix.Diagonal(shape['size'])
                if terrain_config['style'] == 'clay-diorama' and not faceted:
                    node.add(primitive('stone', 0, rounded=True), pos, color, turn, smooth=True, surface=surf or 'clay')
                else:
                    node.add(primitive('stone', 0), pos, color, turn, surface=surf or 'matte')
            elif shape['type'] in ('ball', 'stone'):
                node.ball(pos, tuple(shape['size']), color, angle, surface=surf)
            elif shape['type'] == 'box':
                node.box(pos, tuple(shape['size']), color, shape.get('edge', .035), angle, surface=surf)
            else:
                x, y, z = shape['to']
                node.rod(pos, (x*sign, y, z), shape['radius'], color, shape.get('end'), surface=surf)


def actor(spec):
    # Pose, world position and scale belong exclusively to the frame renderer.
    p = Part(spec['id'])
    kind, color = spec['kind'], spec['color']
    if kind == 'custom':
        assemble(p, spec)
    elif kind == 'robot':
        robot(p, color)
    elif kind == 'cloud':
        cloud(p, color)
    elif kind in ('person', 'mascot'):
        character(p, color, kind == 'person')
    elif kind == 'tree':
        tree(p, 0, 0, 1, color)
    elif kind == 'flower':
        flower(p, 0, 0, 0, 1, color)
    elif kind == 'cube':
        p.box((0, .5, 0), (1, 1, 1), color, .069)
    elif kind == 'sphere':
        p.ball((0, .5, 0), .5, color)
    elif kind == 'cylinder':
        p.rod((0, 0, 0), (0, 1, 0), .5, color)
    else:
        raise ValueError(f'Unknown actor kind: {kind}')


def pot(p, x, z, s, color):
    clay = '#DC754B'
    p.rod((x, 0, z), (x, .421*s, z), .202*s, clay, .281*s)
    p.rod((x, .324*s, z), (x, .361*s, z), .274*s, cream)
    p.rod((x, .39*s, z), (x, .482*s, z), .303*s, '#F49263')
    p.rod((x, .481*s, z), (x, .489*s, z), .261*s, soil)
    flower(p, x, .483*s, z, s, color)


def garden(p):
    for i in range(-4, 5):
        p.ball((i*3.7, -.89, -11), (4.7, rng.uniform(3.5, 5.1), 3), '#A89BB9' if dusk else '#8FCAC0')
        p.ball((i*3.7+1, -.59, -7), (3.5, rng.uniform(1.8, 3.4), 2), '#87BE73')
    for y in (.229, .621):
        p.box((0, y, -3.32), (22, .12, .093), '#E8D9BF')
    for i in range(-25, 26):
        x = .411*i
        p.box((x, .377, -3.234), (.264, .771, .101), cream, .026)
        p.box((x, .744, -3.234), (.189, .189, .096), cream, .016, tau/8)
        p.ball((x, .618, -3.18), .018, '#AE9173')
    for x, z, s in ((-3.44, -2.7, 1.49), (3.31, -2.41, 1.18), (-6, -4, 1.56), (6.4, -5, 1.78)):
        tree(p, x, z, s, '#64AE55')
    # Meandering clay paving, level at the wheel contact plane.
    for j in range(-4, 9):
        x = .27*sin(.73*j)
        p.box((x, -.07, j*.691), (2.77, .147, .684), '#F0C68A' if j % 3 else '#F6D59B', .07)
        for side in (-1, 1):
            p.ball((x+side*1.383, .01, j*.691), (.147, .071, .19), '#FFE4AC')
            for i in range(3):
                p.ball((x+side*rng.uniform(.73, 1.23), .001, j*.691+rng.uniform(-.243, .243)),
                       (.051, .005, .034), '#D9A56C')
    for side in (-1, 1):
        for i in range(13):
            x, z = side*(1.403+i*.387), rng.uniform(-3, -2.15)
            p.ball((x, .131, z), (.477, rng.uniform(.313, .608), .481), (pine, mint, leaf)[i % 3])
            flower(p, x, .07, z+.421, rng.uniform(.479, .912), petals[i % 5])
        for i in range(23):
            x, z = side*rng.uniform(1.541, 2.848), rng.uniform(-1.637, 2.637)
            for k in (-1, 0, 1):
                p.ball((x+k*.053, .071, z), (.036, .132, .047), mint if k else leaf, -k*.571)
            if i % 3 == 0:
                flower(p, x, 0, z+.147, rng.uniform(.287, .565), petals[i % 5])
    pot(p, -1.942, -.527, .854, '#FF7568')
    pot(p, 2.016, -1.065, 1.034, '#FFD249')
    if 'cinematic-foreground-foliage' in detail_accents:
        for side in (-1, 1):
            for i in range(7):
                p.ball((side*(1.2+i*.111), .121, 3.311), (.147, .492, .131), pine, side*.594)


def studio(p):
    p.box((0, 2.09, -5), (26, 4.345, .36), '#93C9D3', .16)
    for side in (-1, 1):
        x = side*2.826
        for i, color in enumerate(('#749CAD', '#ABDADC', cream)):
            r = 1.234-i*.171
            p.rod((x, 2.307, -4.68+i*.147), (x, 2.307, -4.542+i*.147), r, color)
            p.box((x, 1.136, -4.612+i*.147), (2*r, 2.334, .144), color, .027)
        for i in range(3):
            x = side*(2.149+i*.513)
            y = .561+i*.608
            p.rod((x, 0, -1.87), (x, y, -1.87), .342, '#F4A38A' if i == 1 else cream)
            p.ball((x, y+.231, -1.87), .231, (mint, gold, blush)[i])
        pot(p, side*1.884, -.298, .78, petals[side])


def town(p):
    p.box((0, -.035, -2.487), (36, .24, 1.618), cream, .08)
    for i in range(-6, 7):
        x = i*1.728
        h = 1.643+(abs(i)*7 % 4)*.511
        p.box((x, h/2, -4.374), (1.693, h, 1.587), ('#F39877', '#8AC3BB', '#F2BE70')[i % 3])
        p.box((x, h, -4.374), (1.739, .16, 1.719), '#99565E')
        for dx in (-.44, .44):
            for y in (.561, h-.41):
                p.box((x+dx, y, -3.534), (.57, .581, .127), cream)
                p.box((x+dx, y, -3.457), (.487, .494, .041), '#FFE39E' if dusk else '#446584')
                p.box((x+dx, y, -3.42), (.026, .49, .019), cream)
        for k in range(-3, 4):
            p.box((x+k*.228, .93, -3.338), (.23, .174, .586), cream if k % 2 else '#D65856')
    for side in (-1, 1):
        x = side*2.163
        p.rod((x, .064, -1.861), (x, 1.857, -1.861), .052, ink)
        p.ball((x, 1.873, -1.861), .178, '#FFDA81')
        p.rod((x, 1.982, -1.861), (x, 2.16, -1.861), .231, ink, .033)
        tree(p, side*3.027, -2.28, .966, mint)
        pot(p, side*1.853, -1.341, .76, petals[side])


def coast(p):
    p.box((0, -.189, -13), (48, .31, 22), '#3EBDCD')
    for i in range(40):
        p.ball((rng.uniform(-7, 7), -.025, rng.uniform(-13, -2.19)),
               (rng.uniform(.174, .813), .042, .101), '#A0EDE8')
    for i in range(-14, 15):
        p.ball((.449*i, -.041, -2+.151*cos(i)), (.449, .107, .263), cream)
    for side in (-1, 1):
        for i in range(8):
            p.ball((side*rng.uniform(1.764, 3.11), 0, rng.uniform(-1.868, .934)),
                   (.299, rng.uniform(.128, .418), .334), ('#859EA1', '#B9B3A3')[i % 2])
    x, z = 3.714, -6.53
    p.ball((x, -.12, z), (1.501, .52, 1.306), '#809598')
    for i in range(5):
        p.rod((x, .33+i*.451, z), (x, .33+(i+1)*.451, z), .587-.053*i,
              cream if i % 2 == 0 else '#E05C4F', .587-.053*(i+1))
    p.rod((x, 2.573, z), (x, 2.686, z), .453, ink)
    p.rod((x, 2.686, z), (x, 3.12, z), .29, gold)
    p.rod((x, 3.12, z), (x, 3.53, z), .42, '#E05C4F', .024)
    p.rod((-2.147, 0, -1.63), (-2.861, 2.529, -1.63), .142, soil, .088)
    for i in range(7):
        a = i*tau/7
        p.ball((-2.861+.73*cos(a), 2.529+.262*sin(a), -1.63+.704*sin(a)),
               (.875, .149, .347), leaf if i % 2 else mint, .447*sin(a))


TERRAIN_LIMIT = 24


def voxel_axis(size):
    extent = ceil(TERRAIN_LIMIT / size)
    # Omit a sliver if its edge exports to the same Float32 coordinate as the world edge.
    if Vector(((extent - 1) * size, 0, 0)).x >= TERRAIN_LIMIT:
        extent -= 1
    return [-TERRAIN_LIMIT] + [index * size for index in range(1 - extent, extent)] + [TERRAIN_LIMIT]


def voxel_levels(axis, height, clear, step):
    intervals = list(zip(axis, axis[1:]))
    centers = [(a + b) / 2 for a, b in intervals]
    nearest = [max(a, -b, 0) for a, b in intervals]
    distance_squared = [n * n for n in nearest]
    clear_squared = clear * clear
    # Bias ties by a billionth of a step to absorb decimal representation error.
    return [[0 if distance_squared[x] + distance_squared[z] <= clear_squared
             else floor(height(cx, cz) / step + 0.5 + 1e-9)
             for x, cx in enumerate(centers)] for z, cz in enumerate(centers)]


def voxel_export_axis(axis):
    return [Vector((edge, 0, 0)).x for edge in axis]


def voxel_height_at(axis, levels, step, x, z):
    """Look up the topmost surface of the Float32 mesh, including shared edges."""
    if abs(x) > TERRAIN_LIMIT or abs(z) > TERRAIN_LIMIT:
        return 0
    last = len(axis) - 2
    i = min(last, bisect_right(axis, x) - 1)
    j = min(last, bisect_right(axis, z) - 1)
    left = i - 1 if i and x == axis[i] else i
    back = j - 1 if j and z == axis[j] else j
    return max(levels[j][i], levels[j][left], levels[back][i], levels[back][left]) * step


def voxel_surface(axis, levels, step):
    count = len(axis) - 1
    first = levels[0][0]
    if all(level == first for row in levels for level in row):
        y = first * step
        lo, hi = axis[0], axis[-1]
        return [Vector(p) for p in ((lo, y, lo), (lo, y, hi), (hi, y, hi), (hi, y, lo))], [(0, 1, 2, 3)]

    vertices, faces = [], []

    @lru_cache(None)
    def vertex(x, z, level):
        vertices.append(Vector((axis[x], level * step, axis[z])))
        return len(vertices) - 1

    @lru_cache(None)
    def corner_levels(x, z):
        return sorted({levels[j][i] for j in (z - 1, z) for i in (x - 1, x)
                       if 0 <= i < count and 0 <= j < count})

    def wall(a, b, low, high):
        # Share each vertical edge segment with every wall touching that corner.
        left = [low, *(h for h in corner_levels(*a) if low < h < high), high]
        right = [low, *(h for h in corner_levels(*b) if low < h < high), high]
        i = j = 0
        while i + 1 < len(left) or j + 1 < len(right):
            edge = [vertex(*a, left[i]), vertex(*b, right[j])]
            next_a = left[i + 1] if i + 1 < len(left) else high + 1
            next_b = right[j + 1] if j + 1 < len(right) else high + 1
            if next_b <= next_a:
                j += 1
                edge.append(vertex(*b, right[j]))
            if next_a <= next_b:
                i += 1
                edge.append(vertex(*a, left[i]))
            faces.append(tuple(edge))

    for z, row in enumerate(levels):
        for x, top in enumerate(row):
            faces.append((vertex(x, z, top), vertex(x, z + 1, top),
                          vertex(x + 1, z + 1, top), vertex(x + 1, z, top)))
            if x and row[x - 1] != top:
                west = row[x - 1]
                a, b = (x, z), (x, z + 1)
                if top > west:
                    wall(a, b, west, top)
                else:
                    wall(b, a, top, west)
            if z and levels[z - 1][x] != top:
                south = levels[z - 1][x]
                a, b = (x, z), (x + 1, z)
                if south > top:
                    wall(a, b, top, south)
                else:
                    wall(b, a, south, top)
    return vertices, faces


def prop_copies(group, random, grid_centers, clay_terrain):
    scatter = group.get('scatter')
    align = bool(grid_centers and scatter and scatter.get('alignToGrid'))
    if align:
        xz_centers = []
        for at, span in zip(group['at'][::2], scatter['span'][::2]):
            # Compare in export precision, including a zero-width span at a grid center.
            low, high, _ = Vector((at - span / 2, at + span / 2, 0))
            xz_centers.append([c for c in grid_centers if low <= c <= high])
    thin_clutter = clay_terrain and scatter and scatter['count'] >= 80 and group['scale'] < 0.08
    for idx in range(scatter['count'] if scatter else 1):
        x, y, z = group['at']
        rotation = group['rotation'].copy()
        scale = group['scale']
        if scatter:
            dx, dy, dz = [random.uniform(-v / 2, v / 2) for v in scatter['span']]
            x, y, z = x + dx, y + dy, z + dz
            scale *= random.uniform(scatter['minScale'], 1)
            rotation[1] += random.uniform(-scatter['yaw'], scatter['yaw'])
        if thin_clutter and idx % 2 == 1:
            continue
        if align:
            if not all(xz_centers):
                continue
            x, z = (min(centers, key=lambda c: abs(c - value))
                    for centers, value in zip(xz_centers, (x, z)))
        yield x, y, z, rotation, scale


def landscape(data):
    from math import exp, hypot
    from mathutils import Euler
    terrain = data['terrain']
    seed = data['seed']
    random = Random(seed)
    clay_terrain = terrain_config['style'] == 'clay-diorama' and not faceted and not voxel
    features = [(f['x'], f['z'], f['radius'], f['height'], f['rim'])
                for f in terrain['features']]

    def continuous_height(x, z):
        # A flat apron for feet, with a continuous transition to the outer relief.
        fade = min(1, max(0, (hypot(x, z)-terrain['clear'])*2))
        if clay_terrain:
            h = terrain['relief']*(sin(x*3.2+seed)*cos(2.6*z)+.28*sin(7.5*x+4.2*z)+.12*cos(11*z-6*x))
            h += 0.018 * sin(x * 1.7 + seed) * cos(z * 1.9 - seed)
            rim_k = 4.2
        else:
            h = terrain['relief']*(sin(x*4+seed)*cos(3*z)+.38*sin(11*x+5*z)+.2*cos(17*z-8*x))
            rim_k = 6.0
        for cx, cz, radius, lift, rim in features:
            if abs(x-cx)>radius*1.6 or abs(z-cz)>radius*1.6:
                continue
            d = hypot(x-cx, z-cz)/radius
            h += lift*max(0, 1-d*d)**1.4 + rim*exp(-((d-.95)*rim_k)**2)
        return h*fade

    terraced = terrain_config['style'] == 'voxel-terraced'
    floor = Part('~Terrain', backdrop=True)
    floor.surface = 'clay' if clay_terrain else 'matte'
    height = continuous_height
    if terraced:
        grid = terrain_config['grid']
        step = grid['stepHeight']
        axis = voxel_axis(grid['cellSize']) if features or terrain['relief'] else [-TERRAIN_LIMIT, TERRAIN_LIMIT]
        levels = voxel_levels(axis, continuous_height, terrain['clear'], step)
        verts, faces = voxel_surface(axis, levels, step)
        export_axis = voxel_export_axis(axis)

        def height(x, z):
            return voxel_height_at(export_axis, levels, step, x, z)
    else:
        if features or terrain['relief']:
            # Denser sampling near the action, sparse out to the horizon.
            axis = [i*.064 for i in range(-72,73)] + [4.608+i*.24 for i in range(1,45)] + [20,TERRAIN_LIMIT]
            axis = sorted(set(axis+[-x for x in axis]))
        else:
            axis = [-TERRAIN_LIMIT,TERRAIN_LIMIT]
        n = len(axis)
        verts = [Vector((x,height(x,z),z)) for z in axis for x in axis]
        faces = [(i,i+n,i+n+1,i+1) for i in range(n*(n-1)) if i%n!=n-1]
    floor.add((verts,faces), (0,0,0), terrain['color'], smooth=not (faceted or terraced))
    groups = data['groups']
    layers = {layer: Part('~' + layer, backdrop=True)
              for layer in dict.fromkeys(group['layer'] for group in groups)}
    grid_centers = []
    if terraced and any(g.get('scatter', {}).get('alignToGrid') for g in groups):
        # Flat terrain still exports as two triangles. Use the full logical grid for props.
        edges = voxel_axis(grid['cellSize'])
        grid_centers = [Vector(((a + b) / 2, 0, 0)).x for a, b in zip(edges, edges[1:])]
    # Sample every group in recipe order before giving fixed props first claim on space.
    layouts = [(group, bool(grid_centers and group.get('scatter', {}).get('alignToGrid')),
                list(prop_copies(group, random, grid_centers, clay_terrain))) for group in groups]
    occupied, occupied_centers = [], set()
    for group, align, copies in sorted(layouts, key=lambda layout: layout[1]):
        node = layers[group['layer']]
        for x, y, z, rotation, scale in copies:
            if align and (x, z) in occupied_centers:
                continue
            if group['snap']:
                y += height(x, z)
            turn = Euler(tuple(a * tau / 360 for a in rotation)).to_matrix()
            origin = Vector((x, y, z))
            start = len(node.points)
            if align:
                face_start = len(node.faces)
                slots = node.slots.copy()
            draw_shapes(node, group, group['shapes'])
            placed = [xyz(origin + turn @ Vector((u, w, -v)) * scale)
                      for u, v, w in node.points[start:]]
            if grid_centers:
                # Blender's horizontal plane is XY. Use the transformed mesh footprint.
                xs, zs, _ = zip(*placed)
                west, east, south, north = min(xs), max(xs), min(zs), max(zs)
                # ponytail: bounded by the 900-shape recipe limit. Index by cell if that grows.
                if align and any(west < e and east > w and south < n and north > s
                                 for w, e, s, n in occupied):
                    del node.points[start:]
                    del node.faces[face_start:]
                    del node.indices[face_start:]
                    del node.smooth[face_start:]
                    node.slots = slots
                    continue
                occupied.append((west, east, south, north))
            if align:
                occupied_centers.add((x, z))
            node.points[start:] = placed


def backdrop(location):
    world = Part('~Set', backdrop=True)
    env = location['environment']
    if 'set' in location:
        landscape(location['set'])
    else:
        base = {'garden': '#A1D662', 'studio': '#EAD4BC', 'town': '#9BAFBA', 'coast': '#F6D69E'}[env]
        start = -2 if env == 'coast' else -24
        world.box((0, -.15, (24+start)/2), (48, .3, 24-start), base, 0)
        {'garden': garden, 'studio': studio, 'town': town, 'coast': coast}[env](world)
        if 'stage-cutaway-ring' in detail_accents:
            for radius, y, color in ((1.79, .008, ink), (1.731, .013, '#60DEDE'), (1.68, .018, '#374F64')):
                world.rod((0, -.031, 0), (0, y, 0), radius, color)
            for i in range(32):
                a = i*tau/32
                world.rod((1.54*cos(a), .019, 1.54*sin(a)), (1.649*cos(a), .019, 1.649*sin(a)),
                          .012, gold if i % 4 == 0 else cream)


def reset_stage():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    material.cache_clear()
    parts.clear()
    rng.seed(42)


parts = []
reset_stage()
if 'sets' not in scene:
    backdrop(scene)
for spec in scene['actors']:
    actor(spec)
for part in parts:
    part.bake()
output = work / 'public' / 'models' / 'scene.glb'
output.parent.mkdir(parents=True, exist_ok=True)


def export(path, selected=False):
    result = bpy.ops.export_scene.gltf(filepath=str(path), export_format='GLB', export_yup=True,
                                       use_selection=selected, export_animations=False, check_existing=False)
    if 'FINISHED' not in result:
        raise RuntimeError(f'Unable to export {path}: {result}')


export(output)
for spec in scene['actors']:
    if spec['kind'] == 'custom':
        bpy.ops.object.select_all(action='DESELECT')
        root = bpy.data.objects[spec['id']]
        root.select_set(True)
        for obj in root.children_recursive:
            obj.select_set(True)
        export(output.with_name(spec['id'] + '.glb'), selected=True)


# Multi-location projects share one cast-only scene.glb across all cuts.
for index, location in enumerate(scene.get('sets', [])):
    reset_stage()
    backdrop(location)
    for part in parts:
        part.bake()
    export(output.with_name(f'set-{index}.glb'))
