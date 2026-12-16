"""Measure intersecting volumes of the rendered, watertight GLB shells."""
import json
from pathlib import Path
from sys import argv

import bmesh
import bpy
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

WELD = 1e-6
VOLUME_EPS = 1e-8


def measure(raw):
    mesh = bmesh.new()
    mesh.from_mesh(raw)
    volume = abs(mesh.calc_volume(signed=True))
    mesh.free()
    return volume


def object_with_mesh(name, vertices, faces):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def intersect_volume(left, right):
    modifier = left.modifiers.new('Audit exact intersection', 'BOOLEAN')
    modifier.operation = 'INTERSECT'
    modifier.solver = 'EXACT'
    modifier.object = right
    bpy.context.view_layer.update()
    result = left.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    volume = measure(result)
    left.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh_clear()
    left.modifiers.remove(modifier)
    return volume


def calibrate():
    bpy.ops.mesh.primitive_cube_add(size=2)
    left = bpy.context.object
    bpy.ops.mesh.primitive_cube_add(size=2)
    right = bpy.context.object
    cases = []
    for label, center, scale, expected in [
        ('overlap', 1.5, 1, 2),
        ('touch', 2, 1, 0),
        ('separated', 2.01, 1, 0),
        ('contained', 0, .5, 1),
    ]:
        right.location.x = center
        right.scale = (scale,) * 3
        volume = intersect_volume(left, right)
        assert abs(volume - expected) < 1e-6, (label, volume, expected)
        cases.append({'case': label, 'expected': expected, 'measured': volume})
    bpy.data.objects.remove(left, do_unlink=True)
    bpy.data.objects.remove(right, do_unlink=True)
    return cases


def shells(mesh):
    data = bmesh.new()
    vertices = [data.verts.new(v) for v in mesh['vertices']]
    indices = mesh['indices']
    for i in range(0, len(indices), 3):
        data.faces.new([vertices[j] for j in indices[i:i+3]])
    bmesh.ops.remove_doubles(data, verts=list(data.verts), dist=WELD)
    seen = set()
    result = []
    for start in data.faces:
        if start in seen:
            continue
        component = []
        queue = [start]
        seen.add(start)
        while queue:
            face = queue.pop()
            component.append(face)
            for edge in face.edges:
                for neighbor in edge.link_faces:
                    if neighbor not in seen:
                        queue.append(neighbor)
                        seen.add(neighbor)
        bad_edges = sum(not edge.is_manifold for edge in {e for f in component for e in f.edges})
        assert bad_edges == 0, (mesh['name'], mesh['parent'], len(component), bad_edges)
        coords = {v: i for i, v in enumerate(dict.fromkeys(v for f in component for v in f.verts))}
        vertices = [tuple(v.co) for v in coords]
        faces = [tuple(coords[v] for v in f.verts) for f in component]
        obj = object_with_mesh(f"{mesh['name']}:{len(result)}", vertices, faces)
        if measure(obj.data) < VOLUME_EPS:
            raise ValueError(f"Degenerate shell: {mesh['name']}:{len(result)}")
        result.append((vertices, faces, obj))
    data.free()
    return result


def matrix_from(array):
    return Matrix([[array[col*4 + row] for col in range(4)] for row in range(4)])


def transformed(parts, actor, include_hidden):
    result = []
    for index, vertices, faces, obj in parts:
        item = actor['meshes'][index]
        if not item['visible'] and not include_hidden:
            continue
        matrix = matrix_from(item['matrix'])
        world = [matrix @ Vector(v) for v in vertices]
        bounds = [(min(v[i] for v in world), max(v[i] for v in world)) for i in range(3)]
        result.append((world, faces, obj, bounds))
    return result


def set_vertices(obj, vertices):
    obj.data.vertices.foreach_set('co', [c for v in vertices for c in v])
    obj.data.update()


def audit(path, mode='visible'):
    data = json.loads(path.read_text())
    assert data['reverseOrderMatches']
    first,last=data.get('frameRange', [data['frames'][0]['frame'], data['frames'][-1]['frame']])
    assert [row['frame'] for row in data['frames']] == list(range(first,last+1))
    actors = [a['name'] for a in data['frames'][0]['actors']]
    parts = {actor: [] for actor in actors}
    for row in data['meshes']:
        parts[row['actor']].extend((row['index'], *part) for part in shells(row))
    if mode in ('hidden', 'all'):
        for row in data['frames']:
            for actor in row['actors']:
                if actor['visible']:
                    assert all(mesh['visible'] for mesh in actor['meshes']), actor['name']
    frame_results = []
    for row in data['frames']:
        frame = {'frame': row['frame'], 'visible': [a['visible'] for a in row['actors']],
                 'origins': [a['origin'] for a in row['actors']], 'candidatePairs': 0,
                 'surfacePairs': 0, 'overlaps': [], 'minAabbGap': None}
        if mode == 'hidden' and all(frame['visible']):
            continue
        if mode != 'visible' or all(frame['visible']):
            left, right = [transformed(parts[a['name']], a, mode != 'visible' and not a['visible']) for a in row['actors']]
            assert left and right
            minimum = float('inf')
            for lv, lf, lo, lb in left:
                for rv, rf, ro, rb in right:
                    gaps = [max(b[0] - a[1], a[0] - b[1], 0) for a, b in zip(lb, rb)]
                    gap = sum(g*g for g in gaps)**.5
                    minimum = min(gap, minimum)
                    if gap > WELD:
                        continue
                    frame['candidatePairs'] += 1
                    tree_left = BVHTree.FromPolygons(lv, lf, all_triangles=True)
                    tree_right = BVHTree.FromPolygons(rv, rf, all_triangles=True)
                    surface_pairs = len(tree_left.overlap(tree_right))
                    frame['surfacePairs'] += surface_pairs
                    set_vertices(lo, lv)
                    set_vertices(ro, rv)
                    volume = intersect_volume(lo, ro)
                    if volume > VOLUME_EPS:
                        frame['overlaps'].append({'parts': [lo.name,ro.name], 'volume': volume,
                                                   'intersectingTrianglePairs': surface_pairs})
            frame['minAabbGap'] = minimum
        frame_results.append(frame)
    return {'objects': actors, 'closedShells': {a: len(p) for a,p in parts.items()},
            'weldTolerance': WELD, 'volumeTolerance': VOLUME_EPS, 'frames': frame_results}


if __name__ == '__main__':
    from mathutils import Vector
    source, destination, *mode = argv[argv.index('--')+1:]
    source, destination = Path(source), Path(destination)
    assert mode in ([], ['hidden'], ['all'])
    bpy.ops.wm.read_factory_settings(use_empty=True)
    calibration = calibrate()
    result = audit(source, mode[0] if mode else 'visible')
    with destination.open('x') as target:
        json.dump({**result, 'calibration': calibration, 'blenderVersion': bpy.app.version_string},
                  target, indent=2)
