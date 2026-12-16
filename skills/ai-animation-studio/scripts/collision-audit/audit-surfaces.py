"""Second geometry pass. Test both complete triangle soups for every runtime frame."""
import json
from pathlib import Path
from sys import argv
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree


def tree(actor, parts):
    vertices, triangles = [], []
    for part in parts:
        offset = len(vertices)
        values = actor['meshes'][part['index']]['matrix']
        matrix = Matrix([values[i:i+4] for i in range(0,16,4)]).transposed()
        vertices.extend(matrix @ point for point in part['points'])
        triangles.extend(tuple(index+offset for index in face) for face in part['faces'])
    return BVHTree.FromPolygons(vertices, triangles, all_triangles=True)


def audit(source):
    data=json.loads(source.read_text())
    names=[a['name'] for a in data['frames'][0]['actors']]
    parts={name:[] for name in names}
    for row in data['meshes']:
        points=[Vector(v) for v in row['vertices']]
        indices=row['indices']
        parts[row['actor']].append({'index':row['index'],'points':points,
                                  'faces':[indices[i:i+3] for i in range(0,len(indices),3)]})
    rows=[]
    for frame in data['frames']:
        for actor in frame['actors']:
            if actor['visible']:
                assert all(mesh['visible'] for mesh in actor['meshes'])
        left,right=(tree(actor,parts[actor['name']]) for actor in frame['actors'])
        rows.append({'frame':frame['frame'],'visible':[a['visible'] for a in frame['actors']],
                     'intersectingTrianglePairs':len(left.overlap(right))})
    first,last=data.get('frameRange', [rows[0]['frame'], rows[-1]['frame']])
    assert [row['frame'] for row in rows]==list(range(first,last+1))
    return {'actors':names,'frames':rows}


if __name__=='__main__':
    source,dest=map(Path,argv[argv.index('--')+1:])
    with dest.open('x') as output:
        json.dump(audit(source),output,indent=2)
